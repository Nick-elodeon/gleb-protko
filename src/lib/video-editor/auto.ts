/**
 * «Видео из бота → готовый ролик» (03-spec §7.5 П5 «Монтаж видео»: готовит сам, публикация через «Да»).
 *
 * Как идёт одна пачка (предложение пишет `pool/propose-video.ts` через `proposeAction`, fn `video.publish`, агент `video_edl`):
 *   queued    предложение записано, ждёт очереди (задача `montage` воркера ИИ-контура, каждые 2 минуты, по одной за раз)
 *   building  монтаж: звук и кадры (только если гейт пула пропустил само видео), расшифровка, план монтажа от Claude (EDL) в стиле
 *             бренда, проект в «Видео» (версия 1 — как есть, версия 2 — монтаж), пост Reels с готовым списком кусков
 *   rendering рендер тем же рендерером, что и обычные Reels (`runRender`, очередь воркера; тяжёлое ffmpeg не держит эту задачу)
 *   asked     пост готов, одна карточка «Опубликовать ролик?» в «Решения» и в Telegram (с кадром); публикация только после «Да»
 *   failed    не вышло: честная строка владельцу, ничего не опубликовано
 *
 * Без титров по умолчанию (решение исполнителя): речь из бота часто неразборчива, а ошибка в титре на экране хуже её отсутствия;
 * титры, плашки и музыку владелец добавляет в редакторе («Другой монтаж»). По той же причине плашки, наезды и музыку плана
 * сюда не берём: рендерер сервера их не рисует, а проект и ролик должны совпадать.
 * Данные людей: ИИ видит кадры и слышит звук ролика, только если гейт пула пропустил видео (без людей, подтверждено, не особые
 * данные, не дети). Иначе монтаж без ИИ: убраны паузы и кадр 9:16. Речь Polar в ИИ не уходит вообще (там бывает здоровье).
 * «Комментарий» к карточке → версия 2 монтажа по правке; правка становится уроком (`area=video`) и попадает в `lessonsFor`.
 */
import { cloudAudioAllowedFor } from "./montage-asr";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AiProposal, Approval, Business, VideoProject } from "@/lib/db/schema";
import { assetBuffer, getAsset } from "@/lib/assets";
import { aiReady, transcribeAudio } from "@/lib/ai";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { linkApproval, markFailed } from "@/lib/ai/loop";
import { aiGateForAsset } from "@/lib/pool/gate";
import { createPost, getBrand, logEvent } from "@/lib/posts";
import { Q, enqueue } from "@/lib/queue";
import { ensurePostApproval } from "@/lib/approvals/posts";
import { SYSTEM, userActor, withTx } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import { t, tr, normalizeLocale } from "@/i18n";
import { escapeHtml } from "@/lib/telegram";
import { analyseVideo, type SourceAnalysis } from "./auto-media";
import { MONTAGE_MAX_VERSION, VIDEO_ORIGIN, howText, igLabel, montageGoal, type HowMade } from "./auto-texts";
import { edlCore } from "./ai";
import { applyEdl, EdlSchema, type Edl } from "./edl";
import { emptyProject, toDoc, withWords } from "./engine";
import { wordsFromText } from "./transcript";
import { VIDEO_LIMITS } from "./limits";
import { projectDefaults, stylePackFor } from "./service";
import { parseDoc, type MontageDoc } from "./doc";

const P = () => schema.aiProposals;
export const MONTAGE_FN = "video.publish";

export type MontageState = "queued" | "building" | "rendering" | "asked" | "failed";
export type MontagePayload = {
  kind: "video_from_pool"; collectionId: string; assetId: string; origin: "bot"; state: MontageState;
  projectId?: string; postId?: string; version?: number; how?: HowMade; seconds?: number; wasSeconds?: number;
  attempts?: number; statusText?: string; error?: string;
  revision?: { n: number; comment: string; by: string | null };
};

const BUILDING_STUCK_MIN = 30;
const RENDERING_STUCK_MIN = 90;

async function patch(id: string, p: Partial<MontagePayload>, set: Record<string, unknown> = {}) {
  await db().update(P()).set({ payload: sql`${P().payload} || ${JSON.stringify(p)}::jsonb`, updatedAt: new Date(), ...set }).where(eq(P().id, id));
}

const sum = (segs: { in: number; out: number }[]) => +segs.reduce((n, s) => n + Math.max(0, s.out - s.in), 0).toFixed(2);

/** Честный статус для экрана и бота: что с роликом сейчас. */
export function montageStatusText(state: MontageState | undefined): string {
  return t({ queued: "media.video.statusQueued", building: "media.video.statusBuilding", rendering: "media.video.statusRendering", asked: "media.video.statusAsked", failed: "media.video.statusFailed" }[state ?? "queued"]);
}

export async function montageStatus(proposalId: string): Promise<{ state: MontageState; text: string; postId: string | null; projectId: string | null } | null> {
  const [p] = await db().select().from(P()).where(and(eq(P().id, proposalId), eq(P().fn, MONTAGE_FN)));
  if (!p) return null;
  const x = p.payload as MontagePayload;
  return { state: x.state, text: montageStatusText(x.state), postId: x.postId ?? null, projectId: x.projectId ?? null };
}

/** Сколько роликов из бота сейчас собирается (строка над списком «Видео»). */
export async function buildingCount(businesses: readonly Business[]): Promise<number> {
  if (!businesses.length) return 0;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(P()).where(and(
    eq(P().fn, MONTAGE_FN), eq(P().status, "pending"), inArray(P().business, [...businesses]), sql`${P().payload}->>'state' in ('queued','building','rendering')`,
  ));
  return r?.n ?? 0;
}

// ------------------------------------------------------------------ job

export async function runMontageJob(now = new Date()): Promise<{ built: number; finished: number; recovered: number }> {
  const finished = await finishRendered(now);
  const recovered = await recoverStuck(now);
  const row = await claimNext(now);
  let built = 0;
  if (row) {
    try { await buildMontage(row, now); built = 1; } catch (e) { await failMontage(row, e); }
  }
  return { built, finished, recovered };
}

/** Взять одно предложение из очереди (параллельные запуски не берут одно и то же). */
async function claimNext(now: Date): Promise<AiProposal | null> {
  const rows = (await db().execute(sql`
    update ai_proposals set payload = jsonb_set(payload, '{state}', '"building"'), updated_at = ${now.toISOString()}::timestamptz
    where id = (select id from ai_proposals where fn = ${MONTAGE_FN} and status = 'pending' and payload->>'kind' = 'video_from_pool' and payload->>'state' = 'queued'
                order by created_at limit 1 for update skip locked)
    returning id`)) as unknown as { id: string }[];
  const id = rows[0]?.id;
  if (!id) return null;
  const [row] = await db().select().from(P()).where(eq(P().id, id));
  return row ?? null;
}

/** Монтаж завис (упал воркер): вернуть в очередь один раз, потом честно «не вышло». */
async function recoverStuck(now: Date): Promise<number> {
  const stuck = await db().select().from(P()).where(and(
    eq(P().fn, MONTAGE_FN), eq(P().status, "pending"), sql`${P().payload}->>'state' = 'building'`, lt(P().updatedAt, new Date(now.getTime() - BUILDING_STUCK_MIN * 60_000)),
  ));
  for (const r of stuck) {
    const x = r.payload as MontagePayload;
    if ((x.attempts ?? 0) < 1) await patch(r.id, { state: "queued", attempts: (x.attempts ?? 0) + 1 });
    else await failMontage(r, new Error(t("media.video.errStuck")));
  }
  return stuck.length;
}

async function failMontage(row: AiProposal, e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  console.error("[montage]", row.id, msg);
  const x = row.payload as MontagePayload;
  await patch(row.id, { state: "failed", error: msg.slice(0, 300), statusText: "failed" });
  await markFailed(row.id, msg);
  if (x.postId) {
    const [post] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, x.postId));
    if (post && post.status !== "published" && post.status !== "scheduled") await db().update(schema.posts).set({ status: "failed", error: msg.slice(0, 300), updatedAt: new Date() }).where(eq(schema.posts.id, x.postId));
  }
  await notifyOwners(row.business, { title: t("media.video.statusFailed"), body: row.why, key: `montage:${row.id}:failed:${x.revision?.n ?? 1}`, entity: { type: "ai_proposal", id: row.id } });
}

// ------------------------------------------------------------------ build

type BrandPack = Awaited<ReturnType<typeof stylePackFor>>["pack"];

/** План монтажа без ИИ: куски речи без пауз, кадр 9:16, концовка бренда. */
function rulesEdl(a: SourceAnalysis, pack: BrandPack): Edl {
  const segs = a.keep.length ? a.keep : [{ start: 0, end: a.probe.duration }];
  const seconds = segs.reduce((n, s) => n + (s.end - s.start), 0);
  return EdlSchema.parse({
    goal: "", format: "reel",
    segments: segs.slice(0, 60).map((s) => ({ src: 0, in: +s.start.toFixed(3), out: +s.end.toFixed(3), speed: 1, focusX: 0.5 })),
    subtitles: { enabled: false, lines: [], emphasis: [] },
    outro: pack.video.outro.endcard && seconds >= 6 ? { text: pack.video.outro.text, hold: pack.video.outro.hold } : null,
    cover: { time: Math.min(a.probe.duration, (segs[0]?.start ?? 0) + 1), title: "" },
    notes: t("media.video.notesRules"),
  });
}

/** Что серверный рендерер умеет: куски, кадрирование, концовка бренда. Титры, плашки, наезды и музыку здесь не рисуем. */
export function renderableEdl(edl: Edl, a: SourceAnalysis, pack: BrandPack): Edl {
  const segs = edl.segments.map((s) => ({ ...s, in: Math.max(0, s.in), out: Math.min(a.probe.duration, s.out), speed: 1 })).filter((s) => s.out - s.in >= 0.2).sort((x, y) => x.in - y.in);
  const safe = segs.length ? segs : [{ src: 0 as const, in: 0, out: a.probe.duration, speed: 1, focusX: 0.5 }];
  const seconds = sum(safe);
  const outro = pack.video.outro.endcard && seconds >= 6 ? (edl.outro ?? { text: pack.video.outro.text, hold: pack.video.outro.hold }) : null;
  return EdlSchema.parse({
    ...edl, format: "reel", segments: safe, subtitles: { enabled: false, lines: [], emphasis: [] }, plaques: [], intro: null, zooms: [], music: null, outro,
    cover: edl.cover ? { ...edl.cover, time: Math.min(edl.cover.time, a.probe.duration) } : { time: Math.min(a.probe.duration, safe[0]!.in + 1), title: "" },
  });
}

/** Куда смотреть при обрезке до 9:16: средневзвешенная точка по кускам (как в `applyEdl`). */
export const focusOf = (edl: Edl): number => {
  const w = edl.segments.reduce((n, s) => n + Math.max(0, s.out - s.in), 0) || 1;
  return +Math.min(1, Math.max(0, edl.segments.reduce((n, s) => n + s.focusX * Math.max(0, s.out - s.in), 0) / w)).toFixed(3);
};

async function ensureProject(row: AiProposal, pay: MontagePayload, business: Business, a: SourceAnalysis, text: string, lang: "lv" | "ru" | "en"): Promise<{ project: VideoProject; base: MontageDoc }> {
  const V = schema.videoProjects, VV = schema.videoVersions;
  if (pay.projectId) {
    const [project] = await db().select().from(V).where(eq(V.id, pay.projectId));
    const [v1] = await db().select().from(VV).where(and(eq(VV.projectId, pay.projectId), eq(VV.version, 1)));
    const parsed = v1 ? parseDoc(v1.doc) : null;
    if (project && parsed?.ok) return { project, base: parsed.doc };
  }
  const { style } = await projectDefaults(business);
  const words = text ? wordsFromText(text, a.probe.duration, a.spans) : [];
  const date = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit" }).format(new Date());
  let p = emptyProject(style, +a.probe.duration.toFixed(2));
  if (words.length) p = withWords(p, words, lang);
  const base = toDoc({ ...p, speechLanguage: lang });
  const [project] = await db().insert(V).values({
    business, title: t("media.video.projectTitle", { date }).slice(0, 120), sourceName: null, sourceBytes: null, durationSec: base.duration,
    speechLanguage: lang, currentVersion: 1, createdBy: null,
  }).returning();
  await db().insert(VV).values({ projectId: project!.id, version: 1, doc: base as Record<string, unknown>, source: "import", note: t("media.video.why").slice(0, 200), createdBy: null });
  await patch(row.id, { projectId: project!.id });
  return { project: project!, base };
}

export async function buildMontage(row: AiProposal, now = new Date()): Promise<void> {
  const pay = row.payload as MontagePayload;
  const business = row.business as Business;
  const revision = pay.revision ?? null;
  const asset = await getAsset(pay.assetId);
  if (!asset || asset.deletedAt) throw new Error(t("media.video.skipNone"));
  if (asset.bytes > VIDEO_LIMITS.maxBytes) throw new Error(t("media.video.skipTooBig", { max: Math.round(VIDEO_LIMITS.maxBytes / 1024 / 1024) }));
  const buf = await assetBuffer(asset);

  // Кто может видеть ролик: решает гейт пула, не мы. Речь Polar в ИИ не уходит.
  const gate = await aiGateForAsset(pay.assetId);
  const claude = await aiReady().catch(() => false);
  const aiMay = gate.ok && claude;
  // owner (07.12): a Polar voice reaches the cloud transcriber unless MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default); without it the montage goes by frames and pauses
  const speechBlocked = !cloudAudioAllowedFor(business);
  const a = await analyseVideo(buf, { frames: aiMay, audio: aiMay && !speechBlocked });
  if (a.probe.duration < 1) throw new Error(t("media.video.skipNone"));
  if (a.probe.duration > VIDEO_LIMITS.maxTotalSeconds + 0.05) throw new Error(t("media.video.skipTooLong", { max: VIDEO_LIMITS.maxTotalSeconds }));

  const brand = await getBrand(business);
  const lang = (brand.defaultLanguages[0] ?? "lv") as "lv" | "ru" | "en";
  const { pack } = await stylePackFor(business);

  // Расшифровка нужна только ИИ-монтажу и только для видео, которое гейт пропустил (первый раз; правка берёт слова из версии 1).
  let text = "";
  const [existing] = pay.projectId ? await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.id, pay.projectId)) : [];
  if (!existing && aiMay && a.wav && !speechBlocked) {
    try {
      const r = await transcribeAudio({
        agentKey: "voice_transcriber", feature: "montage", audio: a.wav, mime: "audio/wav", seconds: Math.ceil(a.probe.duration), language: lang,
        entity: { type: "ai_proposal", id: row.id }, business, createdBy: null,
      } as Parameters<typeof transcribeAudio>[0]);
      text = r.text.replace(/\s+/gu, " ").trim();
    } catch { /* Gemini не подключён, лимит, пауза: монтируем по кадрам и паузам */ }
  }
  const { project, base } = await ensureProject(row, pay, business, a, text, lang);

  // План монтажа: ИИ (если можно) или правила. В обоих случаях в итоге только то, что умеет рендерер сервера.
  let how: HowMade = !gate.ok ? "people" : !claude ? "nokey" : "rules";
  let edl: Edl | null = null;
  let aiRunId: string | null = null;
  if (aiMay) {
    const goalFix = revision?.comment ?? null;
    const r = await edlCore({
      project, doc: base, actor: SYSTEM, userId: null, ownerNote: goalFix, aiAllowed: gate.ok && gate.material?.aiAllowed === true,
      input: { version: 1, goal: montageGoal(goalFix), format: "reel", frames: a.frames, peopleFree: true, clip: { width: a.probe.width, height: a.probe.height }, idempotencyKey: `auto-montage:${row.id}:${revision?.n ?? 1}` },
    });
    if (r.mode === "ai") { edl = r.edl; how = "ai"; aiRunId = r.runId; }
  }
  const final = renderableEdl(edl ?? rulesEdl(a, pack), a, pack);
  const seconds = sum(final.segments);

  // Версия монтажа в проекте: новая запись, историю не переписываем.
  const defaults = await projectDefaults(business);
  const applied = applyEdl(base, final, { style: defaults.style, frame: defaults.frame });
  const V = schema.videoProjects, VV = schema.videoVersions;
  const version = await withTx(async (tx) => {
    const [cur] = await tx.select({ v: V.currentVersion }).from(V).where(eq(V.id, project.id)).for("update");
    const next = (cur?.v ?? 1) + 1;
    await tx.insert(VV).values({
      projectId: project.id, version: next, doc: applied.doc as Record<string, unknown>, source: "ai_plan", aiRunId,
      note: (revision ? t("media.video.versionNoteFix", { n: revision.n }) : how === "ai" ? t("media.video.versionNote") : t("media.video.versionNoteRules")).slice(0, 200), createdBy: null,
    });
    await tx.update(V).set({ currentVersion: next, durationSec: base.duration, status: "draft", updatedAt: now }).where(eq(V.id, project.id));
    return next;
  });

  // Пост Reels: исходник — само видео; куски и кадрирование лежат в `videoOptions.cut`, рендерит обычный `runRender`.
  const cut = { segments: final.segments.map((s) => ({ start: s.in, end: s.out })), focusX: focusOf(final), fit: pack.video.fit as "cover" | "blur" };
  const videoOptions = { removeSilence: false, maxDurationSec: 90, captions: false, endCard: false, cut }; // no static end card after the montage (owner, 29.11)
  let postId = pay.postId ?? null;
  if (postId) {
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    if (!post || post.status === "scheduled" || post.status === "publishing" || post.status === "published") throw new Error(t("media.video.reviseBusy"));
    await db().update(schema.posts).set({ videoOptions: { ...(post.videoOptions ?? videoOptions), ...videoOptions, coverTitle: post.videoOptions?.coverTitle }, status: "draft", error: null, updatedAt: now }).where(eq(schema.posts.id, postId));
    await logEvent(postId, "montage_revised", t("media.video.evRevised", { fix: t("media.video.versionNoteFix", { n: revision?.n ?? 2 }), seconds }), "system");
  } else {
    const [col] = await db().select({ note: schema.materialCollections.note }).from(schema.materialCollections).where(eq(schema.materialCollections.id, pay.collectionId));
    const post = await createPost({
      format: "reel", business, language: lang, autoGenerate: false, userId: null, assetIds: [pay.assetId],
      brief: (col?.note?.trim() || t("media.video.briefDefault", { brand: brand.name })).slice(0, 1000),
    });
    postId = post.id;
    await db().update(schema.posts).set({ origin: VIDEO_ORIGIN, videoOptions, status: "draft", updatedAt: now }).where(eq(schema.posts.id, postId));
    await db().update(schema.videoProjects).set({ postId }).where(eq(schema.videoProjects.id, project.id));
    await db().update(schema.materialCollections).set({ postId, proposalId: row.id }).where(and(eq(schema.materialCollections.id, pay.collectionId), isNull(schema.materialCollections.postId)));
    await logEvent(postId, "video_linked", t("media.video.evLinked", { title: project.title, how: t(how === "ai" ? "media.video.evByAi" : "media.video.evByRules") }), "system");
  }
  await patch(row.id, {
    state: "rendering", projectId: project.id, postId, version, how, seconds, wasSeconds: pay.seconds, statusText: "rendering",
  }, { subjectType: "post", subjectId: postId, ...(aiRunId ? { aiRunId } : {}) });
  // Подпись пишет обычная сборка поста (она же рендерит); у версии 2 подпись уже есть — только рендер.
  if (revision) await enqueue(Q.renderPost, { postId });
  else await enqueue(Q.generatePost, { postId });
}

// ------------------------------------------------------------------ after the render: the card

async function ownerIds(business: Business | null): Promise<{ id: string; locale: string | null }[]> {
  const owners = await db().select({ id: schema.users.id, businesses: schema.users.businesses, locale: schema.users.locale }).from(schema.users)
    .where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
  return owners.filter((u) => !business || (u.businesses as string[] | null)?.includes(business) || !(u.businesses as string[] | null)?.length).map((u) => ({ id: u.id, locale: u.locale }));
}

async function notifyOwners(business: Business | null, n: { title: string; body: string; key: string; entity: { type: string; id: string } }): Promise<string[]> {
  try {
    const to = await ownerIds(business);
    if (!to.length) return [];
    const { notify, deliverMany } = await import("@/lib/notify");
    const ids = await withTx((tx) => notify(tx, { to: to.map((u) => u.id), kind: "run_failed", entity: n.entity as never, title: n.title, body: n.body, actorId: null, dedupeKey: n.key }));
    await deliverMany(ids);
    return ids;
  } catch (e) {
    console.error("[montage] notify", (e as Error).message);
    return [];
  }
}

/** Карточка нужна — владельцу в Telegram: текст на его языке, кадр ролика следом. Один раз на карточку (ключ как у самой карточки). */
async function notifyCard(a: Approval, name: string, how: HowMade, ig: { connected: boolean; handle: string | null }): Promise<void> {
  try {
    const owners = await ownerIds(a.business);
    if (!owners.length) return;
    const { notify } = await import("@/lib/notify");
    const { deliverTelegram, telegramTransport } = await import("@/lib/notify/telegram");
    for (const u of owners) {
      const loc = normalizeLocale(u.locale);
      const ids = await withTx((tx) => notify(tx, {
        to: [u.id], kind: "approval_requested", entity: { type: "approval", id: a.id }, actorId: null,
        title: tr(loc, a.preview && (a.preview as { manual?: boolean }).manual === true ? "media.video.cardTitleManual" : "media.video.cardTitle", { name }),
        body: `${igLabel(ig, loc)} ${howText(how, loc)}`, actions: [{ key: "open", label: tr(loc, "media.video.open") }], dedupeKey: `approval:${a.id}:requested:${u.id}`,
      }));
      for (const id of ids) {
        const r = await deliverTelegram(id).catch(() => "error" as const);
        if (r !== "sent") continue;
        // кадр ролика: обложка поста, которую сделал рендер
        const tp = telegramTransport();
        const [n] = await db().select({ chat: schema.users.telegramChatId }).from(schema.notifications).innerJoin(schema.users, eq(schema.users.id, schema.notifications.userId)).where(eq(schema.notifications.id, id));
        const key = (a.preview as { imageKey?: string | null }).imageKey;
        if (tp?.sendPhoto && n?.chat && key) {
          const { getObject } = await import("@/lib/storage");
          await tp.sendPhoto(n.chat, await getObject(key), escapeHtml(tr(loc, "media.video.tgCaption", { name }))).catch(() => undefined);
        }
      }
    }
  } catch (e) {
    console.error("[montage] card notify", (e as Error).message);
  }
}

/** Пост отрендерен → одна карточка и строка «ждёт вашего решения»; рендер упал или завис → честное «не вышло». */
async function finishRendered(now: Date): Promise<number> {
  const rows = await db().select().from(P()).where(and(eq(P().fn, MONTAGE_FN), eq(P().status, "pending"), sql`${P().payload}->>'state' = 'rendering'`));
  let n = 0;
  for (const row of rows) {
    const x = row.payload as MontagePayload;
    if (!x.postId) { await failMontage(row, new Error(t("media.video.errNoPost"))); continue; }
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, x.postId));
    if (!post) { await failMontage(row, new Error(t("media.video.errPostGone"))); continue; }
    if (post.status === "failed") { await failMontage(row, new Error(post.error || t("media.video.statusFailed"))); n++; continue; }
    if (post.status !== "ready") {
      if (row.updatedAt.getTime() < now.getTime() - RENDERING_STUCK_MIN * 60_000) { await failMontage(row, new Error(t("media.video.errRenderStuck"))); n++; }
      continue;
    }
    const approvalId = await ensurePostApproval(post.id);
    if (!approvalId) continue;
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, approvalId));
    if (!a || a.status !== "pending") continue;
    if (row.approvalId === a.id && x.state === "asked") continue;
    await linkApproval(row.id, a.id);
    await patch(row.id, { state: "asked", statusText: "asked" });
    const pv = a.preview as { videoName?: string; how?: HowMade; ig?: { connected: boolean; handle: string | null } };
    await notifyCard(a, pv.videoName ?? t("media.video.untitled"), pv.how ?? x.how ?? "rules", pv.ig ?? { connected: false, handle: null });
    n++;
  }
  return n;
}

// ------------------------------------------------------------------ «Комментарий» → версия 2 монтажа

export type MontageReviseResult =
  | { ok: true; newId: string; version: number; message: string }
  | { ok: false; code: "not_supported" | "too_many" | "busy"; message: string };

/** Карточка ролика (пост с `origin = 'video'`)? Тогда комментарий переделывает монтаж, а не подпись. */
export const isVideoCard = (a: Pick<Approval, "kind" | "preview">): boolean => a.kind === "post.publish" && (a.preview as { origin?: unknown } | null)?.origin === VIDEO_ORIGIN;

/**
 * Комментарий к карточке ролика: карточка закрывается («есть версия 2»), монтаж собирается заново в той же очереди с правкой владельца
 * (как данные для ИИ и как правило `area=video`), через несколько минут приходит новая карточка. Пока монтаж собирается, карточки нет, и это сказано.
 * @throws UserError — пустой комментарий, карточка уже решена.
 */
export async function reviseMontage(session: { userId: string }, a: Approval, rawComment: string, now = new Date()): Promise<MontageReviseResult> {
  const comment = rawComment.trim().slice(0, 600);
  if (comment.length < 2) throw new UserError(t("decisions.revise.napishiteChtoPomenyat"));
  if (a.status !== "pending") throw new UserError(t("decisions.revise.kartochkaUzheNeZhdet"), 409);
  const { assertMayHandle, supersedeForRevision } = await import("@/lib/approvals/service");
  await assertMayHandle(a, session.userId, { now });
  const [p] = await db().select().from(P()).where(and(eq(P().approvalId, a.id), eq(P().fn, MONTAGE_FN)));
  if (!p) return { ok: false, code: "not_supported", message: t("media.video.reviseNoSource") };
  const x = p.payload as MontagePayload;
  if (x.state !== "asked") return { ok: false, code: "busy", message: t("media.video.reviseBusy") };
  const n = (x.revision?.n ?? 1) + 1;
  if (n > MONTAGE_MAX_VERSION) return { ok: false, code: "too_many", message: t("media.video.reviseTooMany", { max: MONTAGE_MAX_VERSION }) };
  if (textHasSpecialCategory(comment)) return { ok: false, code: "not_supported", message: t("media.video.reviseSpecial") };
  if (!x.postId || !x.assetId) return { ok: false, code: "not_supported", message: t("media.video.reviseNoSource") };

  await withTx(async (tx) => {
    await supersedeForRevision(tx, a.id, userActor(session.userId), now);
    // `approvalId` снимаем: пока новой карточки нет, синхронизация карточек не должна закрыть предложение как «заменённое»
    await tx.update(P()).set({
      approvalId: null, status: "pending", decisionComment: comment, feedbackState: "pending", decidedBy: session.userId, decidedAt: null, updatedAt: now,
      payload: sql`${P().payload} || ${JSON.stringify({ state: "queued", revision: { n, comment, by: session.userId }, wasSeconds: x.seconds, statusText: "queued" } satisfies Partial<MontagePayload>)}::jsonb`,
    }).where(eq(P().id, p.id));
  });
  // правило из комментария сразу: следующий монтаж (и эта же версия 2) уже его учтёт
  try { await (await import("@/lib/ai/loop/feedback")).processFeedback(p.id); } catch (e) { console.error("[montage] feedback", (e as Error).message); }
  return { ok: true, newId: a.id, version: n, message: t("media.video.reviseQueued", { n }) };
}

