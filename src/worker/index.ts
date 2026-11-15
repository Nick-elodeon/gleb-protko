import { and, eq, lt } from "drizzle-orm";
import { boss, enqueue, Q, stopBoss, useWorkerBoss } from "@/lib/queue";
import { assertStorageReady } from "@/lib/storage";
import { env, integrationStatus } from "@/lib/env";
import { db, schema, closeDb } from "@/lib/db";
import { getAsset, assetBuffer } from "@/lib/assets";
import { describeImage } from "@/lib/ai";
import { transcribe } from "@/lib/stt";
import { audioForStt, frameFromBuffer } from "@/lib/video";
import { runGenerate, runRender, publishPost, logEvent, notifyFailure } from "@/lib/posts";
import { syncInstagramInsights, syncMetaAds, syncAltegio, refreshIgToken } from "@/lib/sync";
import { weeklyReport } from "@/lib/reports";
import { sendCampaign } from "@/lib/crm/service";
import { runAutomations, inSendingHours, ensureDefaultAutomations } from "@/lib/crm/automations";
import { fromZonedTime } from "date-fns-tz";
import { ymd } from "@/lib/time";
import * as tgm from "@/lib/telegram";
import { flushDeferred } from "@/lib/notify/telegram";

/**
 * Background worker: AI generation, rendering, ffmpeg, publishing, syncs and
 * scheduled reports. Run as a separate process: `npm run worker`.
 */

type Job<T> = { id: string; data: T };
type JobWithMetadata<T> = Job<T> & { retryCount: number; retryLimit: number };

async function ingestAsset({ assetId }: { assetId: string }) {
  const a = await getAsset(assetId);
  if (!a) return;
  const buf = await assetBuffer(a);
  const patch: Partial<typeof schema.assets.$inferInsert> = {};
  if (a.kind === "image" && env().ANTHROPIC_API_KEY) {
    const d = await describeImage(buf);
    patch.description = d.description; patch.tags = d.tags;
  }
  if (a.kind === "video") {
    const tr = await transcribe(await audioForStt(buf), "audio.mp3", "audio/mpeg").catch(() => null);
    if (tr) patch.transcript = tr;
    if (env().ANTHROPIC_API_KEY) {
      const d = await describeImage(await frameFromBuffer(buf)).catch(() => null);
      if (d) { patch.description = `Видео ${Math.round(a.durationSec ?? 0)} с. ${d.description}`; patch.tags = d.tags; }
    }
  }
  if (a.kind === "audio") {
    const tr = await transcribe(buf, a.originalName ?? "audio.ogg", a.mime).catch(() => null);
    if (tr) patch.transcript = tr;
  }
  if (Object.keys(patch).length) await db().update(schema.assets).set(patch).where(eq(schema.assets.id, assetId));
}

/** Posts stuck in "publishing" (worker crash) go back to the queue. */
async function recoverStuck() {
  const stuck = await db().update(schema.posts).set({ status: "approved" })
    .where(and(eq(schema.posts.status, "publishing"), lt(schema.posts.updatedAt, new Date(Date.now() - 75 * 60_000))))
    .returning({ id: schema.posts.id });
  for (const s of stuck) await enqueue(Q.publishPost, { postId: s.id }, { singletonKey: `publish:${s.id}:recover` });
  const gen = await db().update(schema.posts).set({ status: "failed", error: "Генерация прервалась — нажми «Сгенерировать заново»" })
    .where(and(eq(schema.posts.status, "generating"), lt(schema.posts.updatedAt, new Date(Date.now() - 60 * 60_000))))
    .returning({ id: schema.posts.id });
  if (stuck.length || gen.length) console.log(`[worker] recovered publishing=${stuck.length} generating=${gen.length}`);
}

/** 09:00 Riga on the next allowed day. */
function nextSendingWindow() {
  const now = new Date();
  const today9 = fromZonedTime(`${ymd(now)}T09:00:00`, "Europe/Riga");
  return today9 > now ? today9 : new Date(today9.getTime() + 86_400_000);
}

async function main() {
  assertStorageReady();
  useWorkerBoss();
  const b = await boss();
  await ensureDefaultAutomations();
  const tz = env().TZ_BUSINESS;
  console.log("[worker] started", integrationStatus());

  // Ingest after a short delay so posts created right away can still use descriptions.
  await b.work<{ assetId: string }>(Q.ingestAsset, { localConcurrency: 2 }, async (jobs: Job<{ assetId: string }>[]) => {
    for (const j of jobs) await ingestAsset(j.data);
  });
  await b.work<{ postId: string; instruction?: string }>(Q.generatePost, { localConcurrency: 2 }, async (jobs: Job<{ postId: string; instruction?: string }>[]) => {
    for (const j of jobs) {
      // give image descriptions a head start (ingest runs in parallel)
      await new Promise((r) => setTimeout(r, 1500));
      await runGenerate(j.data.postId, j.data.instruction ?? null);
    }
  });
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
      if (!inSendingHours()) { await enqueue(Q.sendCampaign, j.data, { startAfter: nextSendingWindow(), singletonKey: `campaign:${j.data.campaignId}:defer` }); continue; }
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
  await b.work(Q.flushNotifications, async () => {
    const r = await flushDeferred();
    if (r.sent || r.digests) console.log("[notify] flushed", r);
  });
  await b.schedule(Q.flushNotifications, "*/15 * * * *", null, { tz });

  await b.schedule(Q.syncInsights, "15 */6 * * *", null, { tz });
  await b.schedule(Q.syncAds, "30 6 * * *", null, { tz });
  await b.schedule(Q.syncBookings, "*/30 * * * *", null, { tz });
  await b.schedule(Q.refreshToken, "0 4 * * 1", null, { tz });
  await b.schedule(Q.weeklyReport, "0 9 * * 1", null, { tz });

  await recoverStuck();
  setInterval(() => recoverStuck().catch(console.error), 10 * 60_000).unref();

  const shutdown = async () => {
    console.log("[worker] stopping…");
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
