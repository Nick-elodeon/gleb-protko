import { and, eq, gt, lt } from "drizzle-orm";
import { boss, enqueue, Q, stopBoss, useWorkerBoss, ADS_ACTIONS_QUEUE_OPTS, TRACKING_QUEUE_OPTS } from "@/lib/queue";
import { assertStorageReady } from "@/lib/storage";
import { env, integrationStatus } from "@/lib/env";
import { db, schema, closeDb } from "@/lib/db";
import { getAsset, assetBuffer } from "@/lib/assets";
import { describeImage, aiReady } from "@/lib/ai";
import { frameFromBuffer } from "@/lib/video";
import { queueAssetTranscriptionIfAllowed, transcribeMaterialAudio, TRANSCRIBE_WORKER } from "@/lib/pool/transcribe";
import { putObject } from "@/lib/storage";
import { isPoolKey, poolThumbKey } from "@/lib/files/keys";
import { makePoolThumb } from "@/lib/pool/media";
import { encryptionStartProblem } from "@/lib/crypto";
import { runGenerate, runRender, publishPost, logEvent, notifyFailure } from "@/lib/posts";
import { syncInstagramInsights, syncMetaAds, syncAltegio, refreshIgToken } from "@/lib/sync";
import { weeklyReport } from "@/lib/reports";
import { sendCampaign } from "@/lib/crm/service";
import { runAutomations, inSendingHours, ensureDefaultAutomations } from "@/lib/crm/automations";
import { isOutboundPaused } from "@/lib/autopilot/pause";
import { fromZonedTime } from "date-fns-tz";
import { ymd } from "@/lib/time";
import * as tgm from "@/lib/telegram";
import { flushDeferred } from "@/lib/notify/telegram";
import { botTick, weeklyTick } from "@/lib/tgpult";
import { sweepApprovals } from "@/lib/approvals";
import { drainEngine, runSweeps, ensureEngineRules, engineReady, POLL_MS } from "@/lib/engine";
import { assertBoot } from "@/lib/boot-check";
import { HEARTBEAT_EVERY_MS, writeHeartbeat } from "@/lib/ops/worker-health";

/**
 * Background worker: AI generation, rendering, ffmpeg, publishing, syncs and
 * scheduled reports. Run as a separate process: `npm run worker`.
 */

type Job<T> = { id: string; data: T };
type JobWithMetadata<T> = Job<T> & { retryCount: number; retryLimit: number };

/**
 * After an upload (M0-1): the video poster (private preview), transcripts, and the AI description ONLY when the pool gate
 * allows it (`describeImage` asks `aiMayDescribe` first: faces / unchecked people / no class → no model call). The description
 * goes to the asset (studio, post generation) and to the material.
 */
async function ingestAsset({ assetId }: { assetId: string }) {
  const a = await getAsset(assetId);
  if (!a) return;
  const buf = await assetBuffer(a);
  const patch: Partial<typeof schema.assets.$inferInsert> = {};
  const ai = await aiReady();
  let frame: Buffer | null = null;
  if (a.kind === "video") {
    frame = await frameFromBuffer(buf).catch(() => null);
    if (frame && !a.thumbKey && isPoolKey(a.storageKey)) {
      const t = await makePoolThumb(frame);
      if (t) { const k = poolThumbKey(a.storageKey); await putObject(k, t, "image/jpeg"); patch.thumbKey = k; }
    }
  }
  if (a.kind === "image" && ai) {
    const d = await describeImage(buf, { assetId });
    if (d.description || d.tags.length) { patch.description = d.description; patch.tags = d.tags; }
  }
  // the sound goes to cloud STT only when the material's business allows it NOW (a bot batch has no business yet: it is queued when the
  // brand is tapped — lib/pool/transcribe.ts); it goes to the one-at-a-time queue `transcribe-asset`, never runs here (ingest runs two files at once)
  if (a.kind === "video" || a.kind === "audio") await queueAssetTranscriptionIfAllowed(a.id).catch((e) => console.error("[ingest] transcript", (e as Error).message));
  // the montage proxy of a big video now, in the background (a build later decodes no 4K)
  if (a.kind === "video") await (await import("@/lib/video-editor/proxy-prewarm")).queueProxyPrewarm(a);
  if (a.kind === "video") {
    if (ai && frame) {
      const d = await describeImage(frame, { assetId }).catch(() => null);
      if (d && (d.description || d.tags.length)) { patch.description = `Видео ${Math.round(a.durationSec ?? 0)} с. ${d.description}`; patch.tags = d.tags; }
    }
  }
  if (Object.keys(patch).length) await db().update(schema.assets).set(patch).where(eq(schema.assets.id, assetId));
  if (patch.description !== undefined) {
    await db().update(schema.materialItems).set({ description: patch.description, tagsAi: patch.tags ?? [], updatedAt: new Date() })
      .where(eq(schema.materialItems.assetId, assetId));
  }
}

/** At startup: posts left in "generating" by the previous process (restart during an update) are queued again. */
async function resumeGenerating(bootAt: Date) {
  const rows = await db().select({ id: schema.posts.id, format: schema.posts.format, preset: schema.posts.preset }).from(schema.posts)
    .where(and(eq(schema.posts.status, "generating"), lt(schema.posts.updatedAt, bootAt), gt(schema.posts.updatedAt, new Date(bootAt.getTime() - 24 * 3600_000))));
  for (const r of rows) {
    const key = `gen-resume:${r.id}:${bootAt.getTime()}`;
    if (r.format === "carousel" || (r.preset && (r.format === "post" || r.format === "story"))) await enqueue(Q.generateCarousel, { postId: r.id, actorId: null }, { singletonKey: key });
    else await enqueue(Q.generatePost, { postId: r.id }, { singletonKey: key });
  }
  if (rows.length) console.log(`[worker] resumed generating=${rows.length}`);
}

/** Posts stuck in "publishing" (worker crash) go back to the queue. */
async function recoverStuck() {
  const stuck = await db().update(schema.posts).set({ status: "approved" })
    .where(and(eq(schema.posts.status, "publishing"), lt(schema.posts.updatedAt, new Date(Date.now() - 75 * 60_000))))
    .returning({ id: schema.posts.id });
  for (const s of stuck) await enqueue(Q.publishPost, { postId: s.id }, { singletonKey: `publish:${s.id}:recover` });
  const gen = await db().update(schema.posts).set({ status: "failed", error: "Сборка поста прервалась (сервер перезапускался или задание не уложилось в час). Нажмите «Повторить» — тексты и материалы на месте." })
    .where(and(eq(schema.posts.status, "generating"), lt(schema.posts.updatedAt, new Date(Date.now() - 60 * 60_000))))
    .returning({ id: schema.posts.id });
  if (stuck.length || gen.length) console.log(`[worker] recovered publishing=${stuck.length} generating=${gen.length}`);
}

/**
 * Engine loops (wave 2A): the dispatcher polls `domain_events` every 2 s (skip locked, so several workers are safe), the
 * collectors run every minute. Each loop is single-flight: a slow round never overlaps the next one.
 */
function startEngine() {
  let dispatching = false, sweeping = false;
  const dispatch = async () => {
    if (dispatching) return;
    dispatching = true;
    try { const r = await drainEngine({ maxRounds: 10 }); if (r.failed) console.warn("[engine] failed events", r.failed); }
    catch (e) { console.error("[engine] dispatch", e); }
    finally { dispatching = false; }
  };
  const sweep = async () => {
    if (sweeping) return;
    sweeping = true;
    try { await runSweeps(new Date()); } catch (e) { console.error("[engine] sweeps", e); } finally { sweeping = false; }
  };
  setInterval(dispatch, POLL_MS).unref();
  setInterval(sweep, 60_000).unref();
  void sweep();
}

/**
 * Publishing: stuck deliveries, due ones, manual reminders, token upkeep (single flight; each part is idempotent).
 * Started by `main()` on its own: it must not depend on the automation engine (a missing `automation_rules` table turns the
 * engine off, and scheduled posts would then never go out).
 */
function startPublishSweep() {
  let publishing = false;
  const publishTick = async () => {
    if (publishing) return;
    publishing = true;
    try { const { publishMaintenance } = await import("@/lib/content/publish/maintenance"); await publishMaintenance(new Date()); }
    catch (e) { console.error("[publish] maintenance", e instanceof Error ? e.message : "failed"); } finally { publishing = false; }
  };
  setInterval(publishTick, 60_000).unref();
  void publishTick();
}

/** 09:00 Riga on the next allowed day. */
function nextSendingWindow() {
  const now = new Date();
  const today9 = fromZonedTime(`${ymd(now)}T09:00:00`, "Europe/Riga");
  return today9 > now ? today9 : new Date(today9.getTime() + 86_400_000);
}

/** Critic P0-1: a heartbeat every minute; the web process turns silence into 503 on /api/health and an owner alert. */
function startHeartbeat() {
  const info = { pid: process.pid, startedAt: new Date().toISOString(), host: process.env.HOSTNAME };
  const beat = () => writeHeartbeat(info).catch((e) => console.error("[worker] heartbeat", (e as Error).message));
  void beat();
  setInterval(beat, HEARTBEAT_EVERY_MS).unref();
}

async function main() {
  assertBoot("worker");
  assertStorageReady();
  { const p = encryptionStartProblem(); if (p) console.error(`[worker] ВНИМАНИЕ: ${p}`); }
  useWorkerBoss();
  const b = await boss();
  await ensureDefaultAutomations();
  if (await engineReady()) {
    const seeded = await ensureEngineRules();
    if (seeded) console.log(`[engine] seeded ${seeded} rules (legacy rules start with engine = false)`);
    startEngine();
  } else console.warn("[engine] automation_rules missing (migration 0006 not applied): engine is off, legacy rules run");
  startPublishSweep();
  const tz = env().TZ_BUSINESS;
  console.log("[worker] started", integrationStatus());
  startHeartbeat();

  // Ingest after a short delay so posts created right away can still use descriptions.
  await b.work<{ runId: string; forceManual?: boolean }>(Q.adsAnalysis, { localConcurrency: 1 }, async (jobs: Job<{ runId: string; forceManual?: boolean }>[]) => {
    const { executeAnalysis } = await import("@/lib/ads/analysis");
    for (const j of jobs) await executeAnalysis(j.data.runId, { forceManual: j.data.forceManual });
  });
  await b.work<{ runId: string }>(Q.seoAudit, { localConcurrency: 1 }, async (jobs: Job<{ runId: string }>[]) => {
    const { executeSeoAudit } = await import("@/lib/seo/runs");
    for (const j of jobs) await executeSeoAudit(j.data.runId);
  });
  // «Офис маркетологов»: one report at a time (several model calls); the row claims itself, so a second delivery does nothing.
  await b.work<{ id: string }>(Q.adsOffice, { localConcurrency: 1 }, async (jobs: Job<{ id: string }>[]) => {
    const { executeOffice } = await import("@/lib/ads/office/run");
    for (const j of jobs) await executeOffice(j.data.id);
  });
  // «Ремикс»: one run at a time (ffmpeg is heavy); the run claims itself, so a second delivery does nothing.
  await b.work<{ runId: string }>(Q.remixRun, { localConcurrency: 1 }, async (jobs: Job<{ runId: string }>[]) => {
    const { executeRemixRun } = await import("@/lib/remix/run");
    for (const j of jobs) await executeRemixRun(j.data.runId);
  });
  await b.work<{ assetId: string }>(Q.ingestAsset, { localConcurrency: 2 }, async (jobs: Job<{ assetId: string }>[]) => {
    for (const j of jobs) await ingestAsset(j.data);
  });
  // a pool video/voice whose business was set after ingest (bot brand button, panel): its transcript now, if the business allows the cloud
  // ONE file at a time (localConcurrency 1 + batchSize 1: bulk brand changes never start parallel recognitions); the montage does not use
  // this queue; it shares the one whisper.cpp slot, and a person always goes first: the queue does not start a file while a caption /
  // montage job waits and stops a running one for it (whisper-local withWhisperSlot, PRIORITY_KEY; retried, never starved)
  await b.work<{ assetId: string }>(Q.transcribeAsset, { ...TRANSCRIBE_WORKER }, async (jobs: Job<{ assetId: string }>[]) => {
    for (const j of jobs) await transcribeMaterialAudio(j.data.assetId);
  });
  // montage proxies of big pool videos, made at upload: ONE at a time, nice 19, paused while a person's montage / captions job runs
  await b.work<{ assetId: string }>(Q.proxyAsset, { localConcurrency: 1, batchSize: 1 }, async (jobs: Job<{ assetId: string }>[]) => {
    const { prewarmAssetProxy } = await import("@/lib/video-editor/proxy-prewarm");
    for (const j of jobs) await prewarmAssetProxy(j.data.assetId);
  });
  // one-off: the proxies of the last 14 days' videos (uploaded before this existed), within the cache size cap
  void import("@/lib/video-editor/proxy-prewarm").then((m) => m.backfillProxies()).then((n) => n && console.log("[proxy-prewarm] backfill queued", n)).catch((e) => console.error("[proxy-prewarm] backfill", (e as Error).message));
  // M1-6/M1-7: large Telegram files (own Bot API server) and the summary of a quiet batch; health of the Bot API server volume.
  await b.work<{ sourceFileId?: string; collectionId?: string }>(Q.tgFetch, { localConcurrency: 2 }, async (jobs: Job<{ sourceFileId?: string; collectionId?: string }>[]) => {
    const { runTgFetchJob } = await import("@/lib/pool/tg-fetch");
    for (const j of jobs) await runTgFetchJob(j.data);
  });
  await b.work(Q.tgBotApiHealth, async () => {
    const { checkBotApiHealth } = await import("@/lib/pool/botapi-health");
    await checkBotApiHealth();
  });
  await b.schedule(Q.tgBotApiHealth, "*/15 * * * *", null, { tz });
  void import("@/lib/pool/usage").then((m) => m.backfillMaterialUsages()).then((n) => n && console.log("[pool] usages backfilled", n)).catch((e) => console.error("[pool] backfill", e));
  await b.work<{ postId: string; instruction?: string }>(Q.generatePost, { localConcurrency: 2 }, async (jobs: Job<{ postId: string; instruction?: string }>[]) => {
    for (const j of jobs) {
      // give image descriptions a head start (ingest runs in parallel)
      await new Promise((r) => setTimeout(r, 1500));
      await runGenerate(j.data.postId, j.data.instruction ?? null);
    }
  });
  await b.work<{ postId: string; instruction?: string; slide?: number; actorId: string | null; forceManual?: boolean; token?: string }>(Q.generateCarousel, { localConcurrency: 2 }, async (jobs) => {
    const { generateCarousel } = await import("@/lib/content/carousel/pipeline");
    // `token`: a job stopped («Остановить») or replaced («Создать заново») before it started does nothing; a running one stops at once
    for (const j of jobs) await generateCarousel(j.data.postId, j.data.actorId ? { kind: "user", id: j.data.actorId } : { kind: "system" }, { instruction: j.data.instruction, slide: j.data.slide, forceManual: j.data.forceManual, token: j.data.token });
  });
  await b.work<{ sourceId: string }>(Q.crawlCatalog, { localConcurrency: 1 }, async (jobs) => {
    const { runCatalogCrawl } = await import("@/lib/content/carousel/catalog");
    for (const j of jobs) await runCatalogCrawl(j.data.sourceId);
  });
  // Brand style learning from the brand's own Instagram: on demand, on the first start (brands without a learned pack) and weekly.
  await b.work<{ business?: "polar" | "homestory"; actorId?: string | null; mode?: "startup" | "weekly" }>(Q.learnStyle, { localConcurrency: 1 }, async (jobs) => {
    const { learnBrandStyle, brandsToLearn } = await import("@/lib/content/style-learn-run");
    for (const j of jobs) {
      const list = j.data.business ? [j.data.business] : await brandsToLearn(j.data.mode ?? "weekly");
      for (const business of list) {
        try { const v = await learnBrandStyle(business, j.data.actorId ? { kind: "user", id: j.data.actorId } : { kind: "system" }); console.log("[style] learned", business, `v${v.v}`, v.source); }
        catch (e) { console.warn("[style] learning failed", business, (e as Error).message.slice(0, 200)); }
      }
    }
  });
  await b.schedule(Q.learnStyle, "20 5 * * 1", { mode: "weekly" }, { tz });
  void (async () => {
    try {
      const { brandsToLearn } = await import("@/lib/content/style-learn-run");
      for (const business of await brandsToLearn("startup")) await enqueue(Q.learnStyle, { business, mode: "startup" }, { singletonKey: `learn-style:${business}` });
    } catch (e) { console.warn("[style] startup check failed", (e as Error).message.slice(0, 200)); }
  })();
  await b.work<{ postId: string }>(Q.renderPost, { localConcurrency: 1 }, async (jobs: Job<{ postId: string }>[]) => {
    for (const j of jobs) {
      try { await runRender(j.data.postId); }
      catch (err) {
        const msg = (err as Error).message;
        await db().update(schema.posts).set({ status: "failed", error: msg, updatedAt: new Date() }).where(eq(schema.posts.id, j.data.postId));
        await logEvent(j.data.postId, "error", msg);
        await notifyFailure(j.data.postId, `Не удалось отрендерить: ${msg}`);
      }
    }
  });
  await b.work<{ postId: string }>(Q.publishPost, { localConcurrency: 1, includeMetadata: true }, async (jobs: Job<{ postId: string }>[]) => {
    for (const j of jobs) await publishPost(j.data.postId, { finalAttempt: (j as JobWithMetadata<{ postId: string }>).retryCount >= (j as JobWithMetadata<{ postId: string }>).retryLimit });
  });
  await b.work(Q.syncInsights, async () => { console.log("[sync] insights", await syncInstagramInsights()); });
  await b.work(Q.syncAds, async () => { console.log("[sync] ads", await syncMetaAds()); });
  await b.work(Q.syncBookings, async () => { console.log("[sync] bookings", await syncAltegio()); });
  // 0029: the Altegio import and the nightly reconcile (rows only; a run re-queues itself until it is done)
  await b.work<{ runId: string }>(Q.altegioImport, { localConcurrency: 1 }, async (jobs: Job<{ runId: string }>[]) => {
    const { runImport } = await import("@/lib/altegio/import");
    for (const j of jobs) {
      const r = await runImport(j.data.runId);
      console.log("[altegio-import]", j.data.runId, JSON.stringify(r));
      if (r.more) await enqueue(Q.altegioImport, { runId: j.data.runId }, { singletonKey: `altegio-import:${j.data.runId}:${Date.now()}` });
    }
  });
  // 0059: «Переезд из Битрикса» — серверная выгрузка по вебхуку; читает Bitrix24 (только чтение), пишет строки, продолжается с курсора
  await b.work<{ runId: string }>(Q.bitrixExport, { localConcurrency: 1 }, async (jobs: Job<{ runId: string }>[]) => {
    const { runBitrixExport } = await import("@/lib/import/bitrix/export");
    for (const j of jobs) {
      const r = await runBitrixExport(j.data.runId);
      console.log("[bitrix-export]", j.data.runId, r.status, r.more ? "more" : "end");
      if (r.more) await enqueue(Q.bitrixExport, { runId: j.data.runId }, { singletonKey: `bitrix-export:${j.data.runId}:${Date.now()}`, ...(r.delayMs ? { startAfter: new Date(Date.now() + r.delayMs) } : {}) });
    }
  });
  await b.work(Q.altegioNightly, { localConcurrency: 1 }, async () => {
    const { createRun, runImport } = await import("@/lib/altegio/import");
    const run = await createRun("nightly", null);
    const r = await runImport(run.id, { budgetMs: 12 * 60_000 });
    console.log("[altegio-nightly]", JSON.stringify(r));
    if (r.more) await enqueue(Q.altegioImport, { runId: run.id });
  });
  await b.work(Q.refreshToken, async () => { console.log("[ig] token", await refreshIgToken()); });
  await b.work(Q.weeklyReport, async () => { await weeklyReport({ send: true }); });
  await b.work<{ text: string; chatId?: string }>(Q.notify, async (jobs: Job<{ text: string; chatId?: string }>[]) => {
    for (const j of jobs) {
      const chats = j.data.chatId ? [j.data.chatId] : env().TELEGRAM_ALLOWED_CHAT_IDS.split(",").map((s) => s.trim()).filter(Boolean);
      for (const c of chats) await tgm.sendText(c, j.data.text);
    }
  });

  // CRM: mailings and automations
  await b.work<{ campaignId: string }>(Q.sendCampaign, { localConcurrency: 1 }, async (jobs: Job<{ campaignId: string }>[]) => {
    for (const j of jobs) {
      if (!inSendingHours() || (await isOutboundPaused())) { await enqueue(Q.sendCampaign, j.data, { startAfter: nextSendingWindow(), singletonKey: `campaign:${j.data.campaignId}:defer` }); continue; }
      const c = await sendCampaign(j.data.campaignId, "рассылка");
      console.log("[campaign]", c.name, c.stats);
    }
  });
  await b.work(Q.runAutomations, async () => {
    const r = await runAutomations();
    // scheduled broadcasts whose time has come
    const due = await db().select({ id: schema.campaigns.id }).from(schema.campaigns)
      .where(and(eq(schema.campaigns.status, "scheduled"), lt(schema.campaigns.scheduledAt, new Date())));
    for (const d of due) await enqueue(Q.sendCampaign, { campaignId: d.id }, { singletonKey: `campaign:${d.id}` });
    if ("sent" in r && r.sent) console.log("[automations] sent", r.sent);
  });
  await b.schedule(Q.runAutomations, "*/15 * * * *", null, { tz });
  // Lead Ads pull: until the Meta app is published the leadgen webhook carries only test events, so new leads are fetched every 15 min.
  // Same path as the owner's backfill (dedupe by leadgen id); the last 2 days are enough, a fresh lead gets its «call» task.
  await b.work(Q.metaLeadsPull, async () => {
    const { backfillLeads } = await import("@/lib/integrations/meta/leads");
    const r = await backfillLeads(2);
    if (r.added || r.failed) console.log("[meta-leads] pull", { added: r.added, failed: r.failed, found: r.found });
  });
  await b.schedule(Q.metaLeadsPull, "*/15 * * * *", null, { tz });
  await b.work(Q.flushNotifications, async () => {
    const r = await flushDeferred();
    if (r.sent || r.digests) console.log("[notify] flushed", r);
  });
  await b.schedule(Q.flushNotifications, "*/15 * * * *", null, { tz });

  // Wave 2: Telegram pult (digests 08:00 / 19:00, weekly on Monday, «Закрыть день») and the approvals sweep.
  // `@/lib/tgpult` wires the ports on import (2B approvals, 2C digest and pause), so the worker needs no extra setup.
  await b.work(Q.botTick, async () => {
    const r = await botTick();
    const weekly = await weeklyTick();
    if (r.daily || r.evening || weekly || r.closeDay) console.log("[pult] sent", { ...r, weekly });
  });
  await b.schedule(Q.botTick, "*/10 * * * *", null, { tz });
  await b.work(Q.sweepApprovals, async () => {
    const r = await sweepApprovals();
    if (r.expired || r.settled || r.failed) console.log("[approvals] sweep", r);
  });
  await b.schedule(Q.sweepApprovals, "* * * * *", null, { tz });

  // Wave 5 (5E): retention dry run once a day. Only reports and asks for `data.retention`; deleting needs the owner's approval.
  await b.work(Q.dataRetention, async () => {
    const { runDataRetentionTick } = await import("@/lib/data/tick");
    const r = await runDataRetentionTick();
    if (r.reminders || r.files || r.reports || r.report !== "empty") console.log("[data] retention tick", r);
  });
  await b.schedule(Q.dataRetention, "20 3 * * *", null, { tz });

  // Wave 6 (6B): from the 3rd of the month a task for the owner «Закройте прошлый месяц». Only a reminder: nothing is closed automatically.
  await b.work(Q.monthCloseReminder, async () => {
    const { loadFeatureFlags } = await import("@/lib/auth/flags");
    if ((await loadFeatureFlags())["money.close"] === false) return;
    const { syncCloseReminder } = await import("@/lib/reports/close");
    const r = await syncCloseReminder();
    if (r.created || r.completed) console.log("[money] month close reminder", r);
  });
  await b.schedule(Q.monthCloseReminder, "5 9 * * *", null, { tz });

  // M0-2: secrets on an old kid are re-encrypted with the current one (the old key can then leave ENCRYPTION_KEYS).
  await b.work(Q.cryptoRewrap, async () => {
    const { rewrapAll } = await import("@/lib/integrations/rewrap");
    const r = await rewrapAll();
    if (Object.keys(r.updated).length || r.unreadable) console.log("[crypto] rewrap", r);
  });
  await b.schedule(Q.cryptoRewrap, "40 3 * * *", null, { tz });

  // HomeStory blinds: supplier catalogs + price watch (read-only at the suppliers; one summary to the owner per night).
  await b.work(Q.suppliersNightly, { localConcurrency: 1 }, async () => {
    const { runNightly } = await import("@/lib/suppliers/watch");
    const r = await runNightly();
    console.log("[suppliers]", JSON.stringify({ syncs: r.syncs, checked: r.checked, changes: r.changes.length, failed: r.failed, loginFailed: r.loginFailed, suspicious: r.suspicious }));
  });
  await b.schedule(Q.suppliersNightly, "20 3 * * *", null, { tz, retryLimit: 0, expireInSeconds: 60 * 60 });

  // Clients: ways to reach everyone are written down, pairs that look like one person are suggested («Возможный дубль»), expired merge logs are cleaned.
  await b.work(Q.contactDuplicates, { localConcurrency: 1 }, async () => {
    const { sweepDuplicates } = await import("@/lib/crm/identity");
    const r = await sweepDuplicates();
    console.log("[contact-duplicates]", JSON.stringify(r));
  });
  await b.schedule(Q.contactDuplicates, "10 4 * * *", null, { tz, retryLimit: 0, expireInSeconds: 30 * 60 });

  // Estimates learn from the owner's corrections (src/lib/estimates/learn.ts): due sessions 2 min after the last edit, a 5-minute sweep.
  await b.work(Q.estimateLearn, { localConcurrency: 1 }, async () => {
    const { runDueLearning } = await import("@/lib/estimates/learn");
    const r = await runDueLearning();
    if (r.estimates) console.log("[estimate-learn]", JSON.stringify(r));
    // … and the first replies to clients learn from people's edits and «Не отправлять» (src/lib/messaging/reply-learn.ts)
    const rr = await (await import("@/lib/messaging/reply-learn")).runDueReplyLearning().catch((e) => { console.error("[reply-learn]", (e as Error).message); return null; });
    if (rr?.feedback) console.log("[reply-learn]", JSON.stringify(rr));
  });
  await b.schedule(Q.estimateLearn, "*/5 * * * *", null, { tz, retryLimit: 0, expireInSeconds: 10 * 60, singletonKey: "estimate-learn-sweep" });

  // M1-2: Meta read-only sync. One queue, a keyed schedule per job kind (hours are cabinet time inside the job; cron is Riga time).
  await b.work<{ job: string; accountId?: string }>(Q.adsSyncMeta, { localConcurrency: 1 }, async (jobs: Job<{ job: string; accountId?: string }>[]) => {
    const { runMetaSync, SYNC_JOBS } = await import("@/lib/ads/sync");
    for (const j of jobs) {
      if (!(SYNC_JOBS as readonly string[]).includes(j.data.job)) continue;
      const r = await runMetaSync(j.data.job as (typeof SYNC_JOBS)[number], j.data.accountId);
      const bad = r.filter((x) => !x.ok && x.skipped !== "night");
      if (bad.length || r.some((x) => x.rows)) console.log("[ads-sync]", j.data.job, r.map((x) => ({ a: x.account, ok: x.ok, rows: x.rows, skipped: x.skipped, err: x.error })));
    }
  });
  // M4-1: `hourly` (campaign × hour) every hour, skipped inside the job while `ads.protection` is off
  for (const [key, cron] of [["structure", "7 7,10,13,16,19,22 * * *"], ["structure-night", "7 2 * * *"], ["today", "5 7-23 * * *"], ["backfill", "30 2 * * *"], ["breakdowns", "30 3 * * *"], ["activities", "12 */3 * * *"], ["fx", "20 17 * * 1-5"], ["hourly", "35 * * * *"]] as const) {
    await b.schedule(Q.adsSyncMeta, cron, { job: key === "structure-night" ? "structure" : key }, { tz, key });
  }

  // M2-2: Google Ads read-only sync (cabinet hours are checked inside the job; cron is Riga time). ≈ 110 operations per account per day.
  await b.work<{ job: string; accountId?: string }>(Q.adsSyncGoogle, { localConcurrency: 1 }, async (jobs: Job<{ job: string; accountId?: string }>[]) => {
    const { runGoogleSync, GOOGLE_SYNC_JOBS } = await import("@/lib/ads/sync/google");
    for (const j of jobs) {
      if (!(GOOGLE_SYNC_JOBS as readonly string[]).includes(j.data.job)) continue;
      const r = await runGoogleSync(j.data.job as (typeof GOOGLE_SYNC_JOBS)[number], j.data.accountId, { force: j.data.accountId !== undefined && (j.data as { manual?: boolean }).manual === true });
      const bad = r.filter((x) => !x.ok && x.skipped !== "night");
      if (bad.length || r.some((x) => x.rows)) console.log("[ads-sync-google]", j.data.job, r.map((x) => ({ a: x.account, ok: x.ok, rows: x.rows, skipped: x.skipped, err: x.error })));
    }
  });
  for (const [key, cron] of [["structure", "7 1,7,13,19 * * *"], ["today", "5 7-23 * * *"], ["backfill", "30 2 * * *"], ["search_terms", "10 3 * * *"], ["change_event", "12 */3 * * *"], ["recommendations", "5 4 * * *"], ["hourly", "35 * * * *"]] as const) {
    await b.schedule(Q.adsSyncGoogle, cron, { job: key }, { tz, key });
  }
  await b.work<{ business?: string }>(Q.kwPlannerMonthly, { localConcurrency: 1 }, async () => {
    const { runPlannerMonthly } = await import("@/lib/kw/planner");
    console.log("[kw-planner]", await runPlannerMonthly());
  });
  await b.schedule(Q.kwPlannerMonthly, "20 5 5 * *", null, { tz });
  // SEO «по запросам и топам»: Search Console rows of the connected sites. Hourly; only due sites run (22 h / unfinished backfill), the
  // key file and the flag `content.seo_search` are checked inside. A click on «Обновить» sends { siteId } for one site.
  await b.work<{ siteId?: string }>(Q.gscSync, { localConcurrency: 1 }, async (jobs: Job<{ siteId?: string }>[]) => {
    const { loadFeatureFlags } = await import("@/lib/auth/flags");
    if ((await loadFeatureFlags())["content.seo_search"] !== true) return;
    const { runDueSyncs, syncSite } = await import("@/lib/search/gsc-sync");
    for (const j of jobs) {
      const r = j.data?.siteId ? { results: [await syncSite(j.data.siteId)] } : await runDueSyncs();
      if ((r as { results: unknown[] }).results.length) console.log("[gsc-sync]", JSON.stringify(r));
    }
  });
  await b.schedule(Q.gscSync, "50 * * * *", null, { tz, retryLimit: 0, expireInSeconds: 20 * 60, singletonKey: "gsc-sync" });
  // M3: cabinet actions — the reconciler and the automatic returns every 5 min, effect checks daily, the journal chain nightly, the weekly
  // report on Monday. retryLimit 0 (ADS_ACTIONS_QUEUE_OPTS): each job is idempotent, a money action is never repeated by the queue.
  await b.work<{ job: string }>(Q.adsActions, { localConcurrency: 1 }, async (jobs: Job<{ job: string }>[]) => {
    const { runAdsActionsJob } = await import("@/lib/ads/actions/jobs");
    for (const j of jobs) console.log("[ads-actions]", j.data.job, JSON.stringify(await runAdsActionsJob(j.data.job)).slice(0, 300));
  });
  for (const [key, cron] of [["reconcile", "*/5 * * * *"], ["returns", "*/5 * * * *"], ["verify", "15 8 * * *"], ["chain", "50 3 * * *"], ["retention", "55 3 * * *"], ["weekly", "40 8 * * 1"]] as const) {
    await b.schedule(Q.adsActions, cron, { job: key }, { tz, key, ...ADS_ACTIONS_QUEUE_OPTS });
  }
  // catch up overdue returns once at start — by the rules of the intended state (no later actions, stop off), critic P0-1 (3)
  void import("@/lib/ads/actions/jobs").then((m) => m.runAdsActionsJob("startup")).catch((e) => console.error("[ads-actions] startup", e));
  // files that failed before the HEIC fix go back to the queue once (they reach the pool / the chat as if sent now)
  void import("@/lib/pool/tg-fetch").then((m) => m.retryFailedOnce()).then((n) => { if (n) console.log(`[tg-fetch] re-queued ${n} failed files`); }).catch((e) => console.error("[tg-fetch] retry", e));
  // owner 12.12: pool originals lost before the dropWorkingCopy fix are found once — fetched again from Telegram where it still has them,
  // else marked «Файл потерян — пришлите заново» in «Материалы» and «Из Материалов» (originals.ts)
  void import("@/lib/pool/originals").then((m) => m.checkPoolOriginalsOnce()).catch((e) => console.error("[pool-originals] check", e));

  // M5: competitors (all jobs are gated by the flag `ads.competitors` inside; the SERP spend is capped by the monthly limit before every call)
  await b.work<{ slot: "morning" | "noon" | "evening"; businesses?: ("polar" | "homestory")[] }>(Q.serpDaily, { localConcurrency: 1 }, async (jobs: Job<{ slot: "morning" | "noon" | "evening"; businesses?: ("polar" | "homestory")[] }>[]) => {
    const { jobSerpDaily } = await import("@/lib/competitors/jobs");
    for (const j of jobs) console.log("[serp-daily]", j.data.slot, JSON.stringify(await jobSerpDaily(j.data.slot, new Date(), j.data.businesses)));
  });
  await b.work<{ business?: string }>(Q.serpEvents, { localConcurrency: 1 }, async () => {
    const { competitorsOn, BUSINESSES } = await import("@/lib/competitors/jobs");
    if (!(await competitorsOn())) return;
    const { runSerpEvents } = await import("@/lib/competitors/events");
    const { ymd } = await import("@/lib/time");
    for (const biz of BUSINESSES) console.log("[serp-events]", biz, JSON.stringify(await runSerpEvents(biz, ymd(new Date()))));
  });
  await b.work(Q.adlibraryWeekly, { localConcurrency: 1 }, async () => { const { jobAdLibrary } = await import("@/lib/competitors/jobs"); console.log("[adlibrary-weekly]", JSON.stringify(await jobAdLibrary())); });
  await b.schedule(Q.adlibraryWeekly, "30 6 * * 1", null, { tz });
  await b.work(Q.auctionReminder, { localConcurrency: 1 }, async () => { const { jobAuctionReminder } = await import("@/lib/competitors/jobs"); console.log("[auction-reminder]", JSON.stringify(await jobAuctionReminder())); });
  await b.schedule(Q.auctionReminder, "0 8 * * 1", null, { tz });
  await b.work(Q.competitorDigest, { localConcurrency: 1 }, async () => { const { jobDigest } = await import("@/lib/competitors/jobs"); console.log("[competitor-digest]", JSON.stringify(await jobDigest())); });
  await b.schedule(Q.competitorDigest, "45 8 * * 1", null, { tz });
  await b.work(Q.competitorsRetention, { localConcurrency: 1 }, async () => { const { jobRetention } = await import("@/lib/competitors/jobs"); console.log("[competitors-retention]", JSON.stringify(await jobRetention())); });
  await b.schedule(Q.competitorsRetention, "50 3 * * *", null, { tz });
  await b.work(Q.transparencyMonthly, { localConcurrency: 1 }, async () => { const { jobTransparency } = await import("@/lib/competitors/jobs"); console.log("[transparency-monthly]", JSON.stringify(await jobTransparency())); });
  await b.schedule(Q.transparencyMonthly, "30 9 1 * *", null, { tz });

  // ---- M6 end-to-end attribution (MARKETING-PLAN G.8). Explicit queue limits: TRACKING_QUEUE_OPTS (no automatic retry).
  const T = { ...TRACKING_QUEUE_OPTS, tz };
  await b.work(Q.convEnqueue, { localConcurrency: 1 }, async () => { const { scanConversions } = await import("@/lib/conversions/enqueue"); console.log("[conv-enqueue]", JSON.stringify(await scanConversions())); });
  await b.schedule(Q.convEnqueue, "*/10 * * * *", null, T);
  await b.work(Q.convDeliverMeta, { localConcurrency: 1 }, async () => { const { deliverMeta } = await import("@/lib/conversions/meta"); console.log("[conv-deliver-meta]", JSON.stringify(await deliverMeta())); });
  await b.schedule(Q.convDeliverMeta, "*/5 * * * *", null, T);
  await b.work(Q.convDeliverGoogle, { localConcurrency: 1 }, async () => { const { deliverGoogle } = await import("@/lib/conversions/google"); console.log("[conv-deliver-google]", JSON.stringify(await deliverGoogle())); });
  for (const [key, cron] of [["hourly", "20 * * * *"], ["night", "35 3 * * *"]] as const) await b.schedule(Q.convDeliverGoogle, cron, null, { ...T, key });
  await b.work(Q.trackingLinkAltegio, { localConcurrency: 1 }, async () => { const { linkAltegioBookings } = await import("@/lib/tracking/altegio"); console.log("[tracking-link-altegio]", JSON.stringify(await linkAltegioBookings())); });
  await b.schedule(Q.trackingLinkAltegio, "5,35 * * * *", null, T);
  await b.work(Q.altegioReconcileDeep, { localConcurrency: 1 }, async () => { const { reconcileAltegioDeep } = await import("@/lib/tracking/altegio"); console.log("[altegio-reconcile-deep]", JSON.stringify(await reconcileAltegioDeep())); });
  await b.schedule(Q.altegioReconcileDeep, "10 4 * * 0", null, T);
  await b.work(Q.adsReconDaily, { localConcurrency: 1 }, async () => { const { runRecon } = await import("@/lib/tracking/recon"); const { ymd } = await import("@/lib/time"); console.log("[ads-recon-daily]", JSON.stringify(await runRecon(ymd(new Date(Date.now() - 86_400_000))))); });
  await b.schedule(Q.adsReconDaily, "40 6 * * *", null, T);
  await b.work(Q.trackingPrune, { localConcurrency: 1 }, async () => { const { pruneTracking } = await import("@/lib/tracking/prune"); console.log("[tracking-prune]", JSON.stringify(await pruneTracking())); });
  await b.schedule(Q.trackingPrune, "55 3 * * *", null, T);
  await b.work(Q.trackingHealth, { localConcurrency: 1 }, async () => { const { jobTrackingHealth } = await import("@/lib/tracking/health"); console.log("[tracking-health]", JSON.stringify(await jobTrackingHealth())); });
  await b.schedule(Q.trackingHealth, "10 9 * * *", null, T);
  await b.work(Q.metaLeadEnrich, { localConcurrency: 1 }, async () => { const { enrichMetaLeads } = await import("@/lib/tracking/messaging"); console.log("[meta-lead-enrich]", JSON.stringify(await enrichMetaLeads())); });
  await b.schedule(Q.metaLeadEnrich, "45 * * * *", null, T);
  // Почта напрямую: ящики Gmail / Google Workspace (Настройки → Почта), INBOX по UID. Только читает: письма попадают в «Переписку», ничего не отправляется.
  await b.work(Q.mailPoll, { localConcurrency: 1 }, async () => {
    const { pollMailboxes } = await import("@/lib/mail/inbound");
    const r = await pollMailboxes();
    if (r.stored || r.failed || r.errors) console.log("[mail-poll]", JSON.stringify(r));
  });
  await b.schedule(Q.mailPoll, "*/2 * * * *", null, { tz, retryLimit: 0, expireInSeconds: 10 * 60, singletonKey: "mail-poll" });

  // M7: the AI analysis of marketing, early morning Riga time, after the night syncs. Cost-capped by the marketing AI budget (feature marketing.insights);
  // without a key / over budget the same job stores the rule-based analysis. Read-only.
  // S14 + ИИ: серые случаи отписки HomeStory (модель → отписка / ничего / решение). Обработчик идемпотентен по messageId.
  await b.work<{ contactId: string; business: "homestory" | "polar"; channel: string; messageId: string }>(Q.unsubGray, { localConcurrency: 2 }, async (jobs) => {
    const { handleUnsubGray } = await import("@/lib/messaging/unsubscribe-gray");
    for (const j of jobs) await handleUnsubGray(j.data);
  });
  await b.work(Q.marketingInsights, { localConcurrency: 1 }, async () => { const { runDailyInsights } = await import("@/lib/marketing/insights/generate"); console.log("[marketing-insights]", JSON.stringify(await runDailyInsights())); });
  await b.schedule(Q.marketingInsights, "20 5 * * *", null, { tz });
  // Content machine: every 30 min, planned ideas of the next 72 h without a post become written posts (AI ready only; claims make it idempotent).
  await b.work(Q.contentIdeaDrafts, { localConcurrency: 1 }, async () => {
    const { runIdeaDrafts } = await import("@/lib/content/d/idea-drafts");
    const r = await runIdeaDrafts();
    if (r.drafted.length || r.failed || r.submitted.length) console.log("[content-idea-drafts]", JSON.stringify(r));
  });
  {
    const { IDEA_DRAFTS_CRON } = await import("@/lib/content/d/idea-drafts");
    await b.schedule(Q.contentIdeaDrafts, IDEA_DRAFTS_CRON, null, { tz, retryLimit: 0, expireInSeconds: 20 * 60, singletonKey: "content-idea-drafts" });
  }
  // Idea engine (IE3): hourly, published posts are measured at their windows (Instagram/Facebook counters already synced in media_insights,
  // no Meta call) and the weekly leaders are decided as of Monday 06:00 Riga. Read-only; idempotent by (remote id, window).
  await b.work(Q.ideaOutcomes, { localConcurrency: 1 }, async () => {
    const { runIdeaOutcomes } = await import("@/lib/content/d/idea-outcomes");
    const r = await runIdeaOutcomes();
    if (r.measured || r.leaders || r.expired) console.log("[idea-outcomes]", JSON.stringify(r));
  });
  {
    const { IDEA_OUTCOMES_CRON } = await import("@/lib/content/d/idea-outcomes");
    await b.schedule(Q.ideaOutcomes, IDEA_OUTCOMES_CRON, null, { tz, retryLimit: 0, expireInSeconds: 20 * 60, singletonKey: "idea-outcomes" });
  }
  // A6: «Разобрать идею» / «Оценить неделю» on the plan — one job per request, the ideas carry `details.ieQueued` until done.
  await b.work(Q.ideaAnalyse, { localConcurrency: 1 }, async (jobs) => {
    const { analyseStoredIdeas } = await import("@/lib/content/d/idea-analyse");
    for (const j of jobs) {
      const d = (j.data ?? {}) as { ids?: string[]; actorId?: string; batch?: string };
      if (!d.ids?.length) continue;
      const r = await analyseStoredIdeas(d.ids, d.actorId ? { kind: "user", id: d.actorId } : { kind: "system" }, d.batch);
      console.log("[idea-analyse]", JSON.stringify(r));
    }
  });
  // Content autopilot (01.12): evening digest of tomorrow's posts and reminders before a slot — only to the owners' private bot chat.
  await b.work(Q.contentDigest, { localConcurrency: 1 }, async () => {
    const { runEveningDigest } = await import("@/lib/content/d/digest");
    console.log("[content-digest]", JSON.stringify(await runEveningDigest()));
  });
  await b.schedule(Q.contentDigest, "0 19 * * *", null, { tz, retryLimit: 1, expireInSeconds: 30 * 60, singletonKey: "content-digest" });
  // Stage 2: series of posts — the next posts of every live series (60-day window). Idempotent (one post per series day, unique index).
  await b.work(Q.seriesExtend, { localConcurrency: 1 }, async () => {
    const { extendAllSeries } = await import("@/lib/content/series/service");
    const r = await extendAllSeries();
    if (r.created || r.failed) console.log("[series-extend]", JSON.stringify(r));
  });
  await b.schedule(Q.seriesExtend, "35 4 * * *", null, { tz, retryLimit: 1, expireInSeconds: 30 * 60, singletonKey: "series-extend" });
  await b.work(Q.contentReminders, { localConcurrency: 1 }, async () => {
    const { runSlotReminders } = await import("@/lib/content/d/digest");
    const r = await runSlotReminders();
    if (r.reminded || r.moved) console.log("[content-reminders]", JSON.stringify(r));
  });
  await b.schedule(Q.contentReminders, "5 8-21 * * *", null, { tz, retryLimit: 0, expireInSeconds: 20 * 60, singletonKey: "content-reminders" });
  // Wave 2 П5: AI loop (outbox after the undo window, statuses, comments → rules, rule cards, outcomes 08:20, shadow 08:25, photo → post).
  // W3-fx: очереди разделены (AI_LOOP_QUEUES): outbox и sync — своя очередь, montage — своя, adsbt и finance (порциями) — тяжёлая.
  {
    const { AI_LOOP_SCHEDULES, AI_LOOP_QUEUES, queueOfJob } = await import("@/lib/ai/loop/jobs");
    type LoopData = { job: import("@/lib/ai/loop/jobs").AiLoopJob; round?: number };
    for (const q of AI_LOOP_QUEUES) {
      await b.work<LoopData>(q.name, { localConcurrency: q.concurrency }, async (jobs: Job<LoopData>[]) => {
        const { runAiLoopJob } = await import("@/lib/ai/loop/jobs");
        for (const j of jobs) {
          const r = await runAiLoopJob(j.data.job, new Date(), { round: j.data.round });
          if (j.data.job !== "outbox" && j.data.job !== "sync") console.log(`[ai-loop] ${j.data.job}`, JSON.stringify(r));
        }
      });
    }
    for (const [key, cron] of AI_LOOP_SCHEDULES) {
      const q = queueOfJob(key);
      await b.schedule(q.name, cron, { job: key }, { tz, key, retryLimit: 0, expireInSeconds: q.expireInSeconds, singletonKey: `ai-loop:${key}` });
    }
    // Старая общая очередь: расписания, которые теперь живут в других очередях, снимаем (иначе задача сработала бы дважды).
    for (const [key] of AI_LOOP_SCHEDULES) if (queueOfJob(key).name !== Q.aiLoop) await b.unschedule(Q.aiLoop, key).catch(() => undefined);
  }
  await b.schedule(Q.syncInsights, "15 */6 * * *", null, { tz });
  await b.schedule(Q.syncAds, "30 6 * * *", null, { tz });
  await b.schedule(Q.syncBookings, "*/30 * * * *", null, { tz });
  await b.schedule(Q.altegioNightly, "25 3 * * *", null, { tz });
  await b.schedule(Q.refreshToken, "0 4 * * 1", null, { tz });
  await b.schedule(Q.weeklyReport, "0 9 * * 1", null, { tz });

  await recoverStuck();
  void resumeGenerating(new Date(Date.now() - 5_000)).catch((e) => console.error("[worker] resume", e));
  setInterval(() => recoverStuck().catch(console.error), 10 * 60_000).unref();

  const shutdown = async () => {
    console.log("[worker] stopping…");
    (await import("@/lib/video-editor/whisper-local")).killWhisperChildren(); // no whisper-cli outlives the worker (and its lock)
    await stopBoss();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((e) => {
  console.error("[worker] fatal", e);
  process.exit(1);
});
