/**
 * «Ремикс» в панели (порт Social Assist): одно своё видео из материалов → две-три по-настоящему разные версии
 * (петля 7–9 с, «результат вперёд», история ~30 с), каждая — черновой проект «Видео» того же бизнеса, что и исходник.
 *
 * Решение владельца: ремикс только для своих видео компании и своих проектов. Поэтому здесь нет подтверждения прав,
 * юридических галочек, кредитов, тарифов и рабочих пространств Social Assist. Источник — видео пула материалов
 * (`material_items` вида video, права «своё»), результат — материал пула + проект «Видео» с титрами для редактора.
 *
 * Правила:
 *  - бренды не смешиваются: run.business = бизнес исходника (или выбранный, если исходник в «Общем»), варианты наследуют его;
 *  - речь никогда не режется посреди фразы (phrases.ts: snapToPhrases + проверка перед рендером);
 *  - нет концевой заставки и логотипа (render-plan.ts: закрытый список фильтров, project.ts: без плашек);
 *  - планировщик ручной: кадры и речь для выбора кусков в ИИ не уходят. Речь уходит в расшифровку (Gemini через шлюз)
 *    только с галочки человека, через гейт пула и никогда для Polar (`polarTextBlocked`), пока владелец не включил флаг;
 *  - ничего не публикуется: версии остаются черновиками.
 * Тяжёлая работа идёт в воркере (очередь `remix-run`, по одной за раз); страница опрашивает состояние.
 * Хранение: таблицы-заготовки `remix_projects` (запуск: статус + data) и `remix_variants` (версия) из миграции 0010 — без новой миграции.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { libraryMaterial } from "@/lib/pool/published-import";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { HttpError, sessionFromUser, type Session } from "@/lib/auth";
import { assertCan, can } from "@/lib/auth/can";
import { objectToFile } from "@/lib/storage";
import { probe } from "@/lib/video";
import type { Word } from "@/lib/montage/types";
import { ANALYSIS_RATE, encodeWav, rmsWindows, speechSpans, type Span } from "@/lib/video-editor/audio";
import { phrasesOf, speechWindows } from "@/lib/video-editor/from-materials";
import { wordsFromText } from "@/lib/video-editor/transcript";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import type { SourceAnalysis } from "./analysis";
import { parseSceneCuts, rmsDbWindows } from "./media-facts";
import { cutsInsidePhrases, gapsBetween } from "./phrases";
import { applyRemixOptions, parseRemixOptions, type RemixOptions } from "./options";
import { planManualVariants, selectDistinct, type VariantPlan } from "./variants";
import { assertAllowedRenderArgs, buildAudioArgs, buildLoudnessMeasureArgs, buildRenderArgs, buildSilentAudioArgs, fitFor, parseLoudnorm, segmentsDuration } from "./render-plan";
import { assertNoEndCard, variantDoc } from "./project";
import { REMIX_VARIANT } from "./copy";

export const REMIX = {
  minSec: 8,
  maxSec: 600,
  sceneThreshold: 0.3,
  /** A run still «running» after this long was cut off by a restart. */
  staleMs: 90 * 60_000,
} as const;

export type Lang = "lv" | "ru" | "en";
export type RemixInput = { business: Business; materialId: string; options?: Partial<RemixOptions>; aiSpeech?: boolean; language?: Lang };
export type Stage = "queued" | "prepare" | "analyze" | "speech" | "plan" | "render" | "save" | "done";

class RemixError extends Error { constructor(readonly code: string) { super(code); } }

export type RemixRunStatus = "queued" | "running" | "done" | "failed";
/** One built version (a `remix_variants` row; the plan without the transcript). */
export type RemixVariantRow = {
  recipe: "A" | "B" | "C"; durationSec: number; captions: boolean; hook: string | null; chips: Array<{ code: string; value?: string | number }>;
  segments: Array<{ start: number; end: number }>; projectId: string | null; assetId: string | null; materialId: string | null; error: string | null;
};
/** `remix_projects.data` of a run. */
type RunData = {
  materialId?: string; stage?: string; progress?: number; options?: unknown; language?: string | null; aiSpeech?: boolean; speech?: string | null;
  facts?: Record<string, unknown>; errorCode?: string | null; costCents?: number; startedAt?: string | null; finishedAt?: string | null;
};
/** A run as the code sees it: the `remix_projects` row with its data unpacked, plus its versions. */
export type RemixRun = {
  id: string; business: Business; status: RemixRunStatus; materialId: string; sourceAssetId: string; stage: string; progress: number; options: unknown;
  language: string | null; aiSpeech: boolean; speech: string | null; errorCode: string | null; createdBy: string | null; createdAt: Date; startedAt: Date | null; finishedAt: Date | null;
  variants: RemixVariantRow[];
};
type ProjectRow = typeof schema.remixProjects.$inferSelect;
type VariantDbRow = typeof schema.remixVariants.$inferSelect;
const STATUSES: readonly RemixRunStatus[] = ["queued", "running", "done", "failed"];

function toRun(p: ProjectRow, vs: VariantDbRow[]): RemixRun {
  const d = (p.data ?? {}) as RunData;
  const date = (v: string | null | undefined) => (v ? new Date(v) : null);
  return {
    id: p.id, business: p.business, status: STATUSES.includes(p.status as RemixRunStatus) ? p.status as RemixRunStatus : "failed",
    materialId: d.materialId ?? "", sourceAssetId: p.sourceAssetId ?? "", stage: d.stage ?? "queued", progress: d.progress ?? 0, options: d.options ?? {},
    language: d.language ?? null, aiSpeech: d.aiSpeech === true, speech: d.speech ?? null, errorCode: d.errorCode ?? null, createdBy: p.createdBy,
    createdAt: p.createdAt, startedAt: date(d.startedAt), finishedAt: date(d.finishedAt),
    variants: vs.filter((v) => v.projectId === p.id && (v.recipe === "A" || v.recipe === "B" || v.recipe === "C"))
      .sort((a, b) => a.recipe.localeCompare(b.recipe))
      .map((v) => ({ ...(v.data as Omit<RemixVariantRow, "recipe" | "assetId">), recipe: v.recipe as RemixVariantRow["recipe"], assetId: v.assetId })),
  };
}

async function withVariants(rows: ProjectRow[]): Promise<RemixRun[]> {
  if (!rows.length) return [];
  const vs = await db().select().from(schema.remixVariants).where(inArray(schema.remixVariants.projectId, rows.map((r) => r.id)));
  return rows.map((r) => toRun(r, vs));
}

/** Status and a merge into `data` in one statement (the page may read in between: every write leaves a whole state). */
async function patchRun(id: string, patch: RunData, status?: RemixRunStatus) {
  await db().update(schema.remixProjects).set({
    ...(status ? { status } : {}), data: sql`${schema.remixProjects.data} || ${JSON.stringify(patch)}::jsonb`,
  }).where(eq(schema.remixProjects.id, id));
}

/** «Ремикс» flag (the owner can switch remix off on its own; routes check «Видео» first). 404 otherwise, like the editor. */
export async function assertRemixEnabled(): Promise<void> {
  const { loadFeatureFlags } = await import("@/lib/auth/flags");
  if ((await loadFeatureFlags())["content.remix"] !== true) throw new HttpError(404, "Раздел выключен.");
}

// ------------------------------------------------------------------ sources

/** Own pool videos the person may remix for this business (newest first): video, not deleted, rights «своё», not on hold. */
export async function remixSources(s: Session, business: Business | null, limit = 40) {
  const rows = await db().select({
    id: schema.materialItems.id, business: schema.materialItems.business, title: schema.materialItems.title, createdAt: schema.materialItems.createdAt,
    assetId: schema.assets.id, name: schema.assets.originalName, bytes: schema.assets.bytes, durationSec: schema.assets.durationSec, dataClass: schema.assets.dataClass,
  }).from(schema.materialItems).innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(
      eq(schema.materialItems.kind, "video"), isNull(schema.materialItems.deletedAt), isNull(schema.assets.deletedAt), libraryMaterial(),
      eq(schema.materialItems.rights, "own"), sql`${schema.materialItems.state} not in ('hold', 'trashed')`,
      business ? sql`(${schema.materialItems.business} = ${business} or ${schema.materialItems.business} is null)` : sql`true`,
    ))
    .orderBy(desc(schema.materialItems.createdAt)).limit(limit * 2);
  return rows.filter((r) => (!r.business || s.businesses.includes(r.business))
    && (r.durationSec === null || (r.durationSec >= REMIX.minSec && r.durationSec <= REMIX.maxSec))
    && can(s, "pool.read", { type: "material", business: r.business, dataClass: r.dataClass } as never)).slice(0, limit);
}

// ------------------------------------------------------------------ runs (web side)

export async function createRemixRun(s: Session, input: RemixInput): Promise<RemixRun> {
  assertCan(s, "content.write", { business: input.business }, "Недостаточно прав для монтажа видео.");
  const [r] = await db().select({ m: schema.materialItems, a: schema.assets }).from(schema.materialItems)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(eq(schema.materialItems.id, input.materialId), isNull(schema.materialItems.deletedAt), isNull(schema.assets.deletedAt)));
  if (!r) throw new HttpError(404, "Видео не найдено или удалено.");
  if (r.m.kind !== "video") throw new HttpError(400, "Это не видео.");
  // brands never mix: a video of one business is never remixed into the other
  if (r.m.business && r.m.business !== input.business) throw new HttpError(403, "Видео другого бизнеса.");
  if (!can(s, "pool.read", { type: "material", business: r.m.business, dataClass: r.a.dataClass } as never)) throw new HttpError(403, "Нет доступа к этому видео.");
  if (r.m.rights !== "own") throw new HttpError(400, "Ремикс только для своих видео компании: у этого материала другие права.");
  if (r.m.state === "hold" || r.m.state === "trashed") throw new HttpError(400, "Материал на удержании или в корзине.");
  if (r.a.durationSec !== null && r.a.durationSec < REMIX.minSec) throw new HttpError(400, `Видео короче ${REMIX.minSec} секунд: из него не собрать разные версии.`);
  if (r.a.durationSec !== null && r.a.durationSec > REMIX.maxSec) throw new HttpError(413, `Видео длиннее ${REMIX.maxSec / 60} минут.`);
  const [busy] = await db().select({ id: schema.remixProjects.id }).from(schema.remixProjects)
    .where(and(eq(schema.remixProjects.sourceAssetId, r.a.id), inArray(schema.remixProjects.status, ["queued", "running"]), sql`${schema.remixProjects.createdAt} > now() - interval '90 minutes'`)).limit(1);
  if (busy) throw new HttpError(409, "Ремикс этого видео уже собирается.");
  const options = parseRemixOptions(input.options ?? {});
  const data: RunData = { materialId: r.m.id, stage: "queued", progress: 0, options, language: input.language ?? null, aiSpeech: input.aiSpeech === true };
  const [row] = await db().insert(schema.remixProjects).values({
    business: input.business, sourceAssetId: r.a.id, status: "queued", data: data as Record<string, unknown>, createdBy: s.userId,
  }).returning();
  const { enqueue, Q } = await import("@/lib/queue");
  await enqueue(Q.remixRun, { runId: row.id }, { singletonKey: `remix:${row.id}` });
  return toRun(row, []);
}

/** A run left «running» by a restart is shown (and stored) as interrupted, so the person can start again. */
async function settleStale(runs: RemixRun[]): Promise<RemixRun[]> {
  const now = Date.now();
  const stale = runs.filter((r) => (r.status === "running" || r.status === "queued") && now - (r.startedAt ?? r.createdAt).getTime() > REMIX.staleMs);
  if (!stale.length) return runs;
  await db().update(schema.remixProjects).set({ status: "failed", data: sql`${schema.remixProjects.data} || ${JSON.stringify({ errorCode: "REMIX_INTERRUPTED", finishedAt: new Date().toISOString() })}::jsonb` })
    .where(and(inArray(schema.remixProjects.id, stale.map((r) => r.id)), inArray(schema.remixProjects.status, ["queued", "running"])));
  const ids = new Set(stale.map((r) => r.id));
  return runs.map((r) => (ids.has(r.id) ? { ...r, status: "failed" as const, errorCode: "REMIX_INTERRUPTED" } : r));
}

export async function listRemixRuns(s: Session, business: Business | null, limit = 20): Promise<RemixRun[]> {
  const allowed = s.businesses.filter((b) => (!business || b === business) && can(s, "content.write", { business: b }));
  if (!allowed.length) return [];
  const rows = await db().select().from(schema.remixProjects).where(inArray(schema.remixProjects.business, allowed)).orderBy(desc(schema.remixProjects.createdAt)).limit(limit);
  return settleStale(await withVariants(rows));
}

export async function getRemixRun(s: Session, id: string): Promise<RemixRun> {
  if (!/^[0-9a-f-]{36}$/iu.test(id)) throw new HttpError(404, "Ремикс не найден.");
  const [row] = await db().select().from(schema.remixProjects).where(eq(schema.remixProjects.id, id));
  // another business is a 404, not a 403: the id does not leak
  if (!row || !s.businesses.includes(row.business) || !can(s, "content.write", { business: row.business })) throw new HttpError(404, "Ремикс не найден.");
  return (await settleStale(await withVariants([row])))[0];
}

export type RemixRunDto = {
  id: string; business: Business; status: RemixRun["status"]; stage: string; progress: number; error: string | null; speech: string | null;
  createdAt: string; finishedAt: string | null; materialId: string; sourceAssetId: string;
  variants: Array<{ recipe: "A" | "B" | "C"; name: string; text: string; durationSec: number; captions: boolean; hook: string | null; chips: RemixVariantRow["chips"]; projectUrl: string | null; previewUrl: string | null; error: string | null }>;
};

/** What the browser sees: no transcript, no storage keys. */
export function remixRunDto(r: RemixRun): RemixRunDto {
  return {
    id: r.id, business: r.business, status: r.status, stage: r.stage, progress: r.progress, error: r.errorCode, speech: r.speech,
    createdAt: r.createdAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null, materialId: r.materialId, sourceAssetId: r.sourceAssetId,
    variants: (r.variants ?? []).map((v) => ({
      recipe: v.recipe, name: REMIX_VARIANT[v.recipe].name, text: REMIX_VARIANT[v.recipe].text, durationSec: v.durationSec, captions: v.captions, hook: v.hook, chips: v.chips,
      projectUrl: v.projectId ? `/content/video/${v.projectId}${v.assetId ? `?source=${v.assetId}` : ""}` : null,
      previewUrl: v.assetId ? `/api/pool/${v.assetId}/preview` : null, error: v.error,
    })),
  };
}

// ------------------------------------------------------------------ ffmpeg

/** One ffmpeg call with the same hard stop as the rest of the video code (10 min): a broken file never hangs the worker. */
function ffmpeg(args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args);
    const killer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg timed out")); }, 10 * 60_000);
    p.on("close", () => clearTimeout(killer));
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.stderr.on("data", (d) => { err += d; if (err.length > 4_000_000) err = err.slice(-2_000_000); });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout: Buffer.concat(chunks), stderr: err }) : reject(new Error(`ffmpeg ${code}: ${err.slice(-600)}`))));
  });
}

const floats = (raw: Buffer) => new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4)));

/** Local analysis only (nothing leaves the server): scene cuts, loudness per 0.5 s, voiced spans → phrases and the pauses between them. */
export async function analyzeFile(file: string): Promise<{ analysis: SourceAnalysis; spans: Span[] }> {
  const info = await probe(file);
  if (info.duration < REMIX.minSec) throw new RemixError("REMIX_TOO_SHORT");
  if (info.duration > REMIX.maxSec) throw new RemixError("REMIX_TOO_LONG");
  // 4 fps and 320 px wide is plenty for a scene score and keeps the decode cheap (analysis only: nothing is written)
  const scenes = await ffmpeg(["-hide_banner", "-nostdin", "-loglevel", "info", "-i", file, "-an", "-vf", `fps=4,scale=320:-2,select='gt(scene,${REMIX.sceneThreshold})',showinfo`, "-f", "null", "-"]).catch(() => ({ stderr: "" }));
  let spans: Span[] = [];
  let db: number[] = [];
  if (info.hasAudio) {
    const raw = await ffmpeg(["-hide_banner", "-nostdin", "-loglevel", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", "pipe:1"]).then((r) => r.stdout).catch(() => Buffer.alloc(0));
    if (raw.length >= 4 * ANALYSIS_RATE / 2) {
      const samples = floats(raw);
      spans = speechSpans(rmsWindows(samples, ANALYSIS_RATE));
      db = rmsDbWindows(samples, ANALYSIS_RATE, 0.5).slice(0, Math.ceil(info.duration / 0.5));
    }
  }
  const phrases = phrasesOf(spans);
  return {
    spans,
    analysis: {
      durationSec: info.duration, hasAudio: info.hasAudio && db.length > 0, width: info.width, height: info.height,
      sceneCuts: parseSceneCuts(scenes.stderr).filter((c) => c < info.duration), energy: { stepSec: 0.5, db }, silences: gapsBetween(phrases, info.duration), phrases,
      words: [], speechLanguage: null,
    },
  };
}

/** Plans → the person's options → whole phrases (checked) → only really different versions. */
export function planVariants(a: SourceAnalysis, options: RemixOptions): { plans: VariantPlan[]; dropped: string[] } {
  const planned = applyRemixOptions(planManualVariants(a), a, options);
  const whole = planned.filter((p) => !cutsInsidePhrases(p.segments, a.phrases).length && p.durationSec <= VIDEO_LIMITS.maxTotalSeconds - 1);
  const result = selectDistinct(whole);
  return { plans: result.plans, dropped: [...planned.filter((p) => !whole.includes(p)).map((p) => p.recipe), ...result.dropped] };
}

/** One variant → MP4 bytes (cut, reframe 9:16, safe loudnorm). The guard checks every argument list before ffmpeg runs. */
export async function renderVariant(plan: VariantPlan, a: SourceAnalysis, io: { source: string; dir: string; name: string }): Promise<Buffer> {
  const segments = plan.segments;
  const audioFile = path.join(io.dir, `${io.name}.m4a`);
  const output = path.join(io.dir, `${io.name}.mp4`);
  if (a.hasAudio) {
    const measure = buildLoudnessMeasureArgs({ segments }, io.source);
    assertAllowedRenderArgs(measure, { segments });
    const m = await ffmpeg(measure).catch(() => ({ stderr: "" }));
    const audio = buildAudioArgs({ segments, loopSeam: plan.loop, loudness: parseLoudnorm(m.stderr) }, { source: io.source, output: audioFile });
    assertAllowedRenderArgs(audio, { segments });
    await ffmpeg(audio);
  } else {
    const silent = buildSilentAudioArgs(segmentsDuration(segments), audioFile);
    assertAllowedRenderArgs(silent);
    await ffmpeg(silent);
  }
  const args = buildRenderArgs({ segments, fit: fitFor(a.width, a.height), loopSeam: plan.loop, hasAudio: a.hasAudio }, { source: io.source, output, audioFile });
  assertAllowedRenderArgs(args, { segments });
  await ffmpeg(args);
  return readFile(output);
}

// ------------------------------------------------------------------ the run (worker)


/** Speech → words, by pieces of up to 20 s (the text of a piece is laid over its voiced parts), like «Ролик из материалов». */
async function transcribe(file: string, spans: Span[], ctx: { business: Business; language: Lang; userId: string | null; materialId: string; onPiece: (n: number, of: number) => Promise<void> }): Promise<{ words: Word[]; costCents: number; unavailable: boolean }> {
  const { transcribeAudio, AiUnavailable } = await import("@/lib/ai");
  const words: Word[] = [];
  let costCents = 0;
  const windows = speechWindows(spans);
  for (const [i, w] of windows.entries()) {
    await ctx.onPiece(i + 1, windows.length);
    try {
      const raw = await ffmpeg(["-hide_banner", "-nostdin", "-loglevel", "error", "-ss", w.start.toFixed(2), "-t", (w.end - w.start).toFixed(2), "-i", file, "-vn", "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", "pipe:1"]);
      const samples = floats(raw.stdout);
      if (samples.length < ANALYSIS_RATE / 2) continue;
      const wav = Buffer.from(encodeWav(samples, ANALYSIS_RATE));
      if (wav.length > VIDEO_LIMITS.maxAudioBytes) continue;
      const r = await transcribeAudio({
        agentKey: "voice_transcriber", feature: "montage", audio: wav, mime: "audio/wav", seconds: Math.ceil(w.end - w.start), language: ctx.language,
        entity: { type: "material", id: ctx.materialId }, business: ctx.business, createdBy: ctx.userId,
      } as Parameters<typeof transcribeAudio>[0]);
      costCents += r.costCents ?? 0;
      const text = r.text.replace(/\s+/gu, " ").trim();
      if (!text) continue;
      const local = spans.filter((sp) => sp.end > w.start && sp.start < w.end).map((sp) => ({ start: Math.max(0, sp.start - w.start), end: Math.min(w.end, sp.end) - w.start }));
      for (const word of wordsFromText(text, w.end - w.start, local)) words.push({ ...word, id: words.length, start: +(word.start + w.start).toFixed(3), end: +(word.end + w.start).toFixed(3) });
    } catch (e) {
      if (e instanceof AiUnavailable) return { words, costCents, unavailable: true };
    }
  }
  return { words, costCents, unavailable: false };
}

/** Can the speech of this source go to the transcriber? The person's tick stands in for «ai_allowed»; the gate and the Polar rule decide. */
async function speechAllowed(run: RemixRun, m: typeof schema.materialItems.$inferSelect, dataClass: string | null): Promise<"ok" | "off" | "blocked_polar" | "blocked_gate"> {
  if (!run.aiSpeech) return "off";
  // Polar: the speech is never sent while the owner's flag `ai.polar_triage_text` is off (health may be mentioned)
  const { polarTextBlocked } = await import("@/lib/ai/polar-text");
  if (run.business === "polar" && await polarTextBlocked({ business: "polar" })) return "blocked_polar";
  // and a Polar voice reaches a cloud transcriber unless the owner switch MONTAGE_CLOUD_ASR_POLAR=0 (12.12: on by default) (07.12, one rule for every path)
  const { cloudAudioAllowedFor } = await import("@/lib/video-editor/montage-asr");
  if (!cloudAudioAllowedFor(run.business)) return "blocked_polar";
  const { aiMayDescribe, describePeoplelessOn } = await import("@/lib/pool/gate");
  const g = aiMayDescribe({ ...m, aiAllowed: true }, { describePeopleless: await describePeoplelessOn(run.business), assetClass: dataClass });
  return g.ok ? "ok" : "blocked_gate";
}

export async function executeRemixRun(runId: string): Promise<void> {
  // claim: a run is executed once (the queue never retries it; a second delivery finds it taken)
  const claim: RunData = { stage: "prepare", progress: 2, startedAt: new Date().toISOString() };
  const [row] = await db().update(schema.remixProjects).set({ status: "running", data: sql`${schema.remixProjects.data} || ${JSON.stringify(claim)}::jsonb` })
    .where(and(eq(schema.remixProjects.id, runId), eq(schema.remixProjects.status, "queued"))).returning();
  if (!row) return;
  const run = toRun(row, []);
  const dir = await mkdtemp(path.join(tmpdir(), "remix-"));
  const stage = (st: Stage, progress: number) => patchRun(run.id, { stage: st, progress });
  let costCents = 0;
  try {
    const [src] = await db().select({ m: schema.materialItems, a: schema.assets }).from(schema.materialItems)
      .innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
      .where(and(eq(schema.materialItems.id, run.materialId), isNull(schema.materialItems.deletedAt), isNull(schema.assets.deletedAt)));
    if (!src || src.a.id !== run.sourceAssetId) throw new RemixError("REMIX_SOURCE_GONE");
    if (src.m.business && src.m.business !== run.business) throw new RemixError("REMIX_SOURCE_GONE");
    const [u] = run.createdBy ? await db().select().from(schema.users).where(eq(schema.users.id, run.createdBy)) : [];
    if (!u || !u.active) throw new HttpError(403, "Пользователь отключён.");
    const s = await sessionFromUser(u);
    assertCan(s, "content.write", { business: run.business }, "Недостаточно прав для монтажа видео.");
    const file = await objectToFile(src.a.storageKey, dir);

    await stage("analyze", 10);
    const { analysis, spans } = await analyzeFile(file);
    const { getBrand } = await import("@/lib/posts");
    const language: Lang = (run.language as Lang | null) ?? ((await getBrand(run.business)).defaultLanguages[0] as Lang | undefined) ?? "ru";

    let words: Word[] = [];
    let speech: string = analysis.phrases.length ? await speechAllowed(run, src.m, src.a.dataClass) : "no_speech";
    if (speech === "ok") {
      await stage("speech", 20);
      const t = await transcribe(file, spans, {
        business: run.business, language, userId: run.createdBy, materialId: src.m.id,
        onPiece: (n, of) => patchRun(run.id, { progress: 20 + Math.round((n / Math.max(1, of)) * 20) }),
      });
      words = t.words; costCents += t.costCents;
      speech = t.unavailable && !words.length ? "unavailable" : "transcribed";
    }
    analysis.words = words.map((w) => ({ text: (w.raw ?? w.text).trim(), start: w.start, end: w.end })).filter((w) => w.text);
    analysis.speechLanguage = words.length ? language : null;

    await stage("plan", 45);
    const { plans, dropped } = planVariants(analysis, parseRemixOptions(run.options));
    await patchRun(run.id, {
      speech, costCents,
      facts: { durationSec: +analysis.durationSec.toFixed(2), width: analysis.width, height: analysis.height, hasAudio: analysis.hasAudio, sceneCuts: analysis.sceneCuts.length, phrases: analysis.phrases.length, words: words.length, dropped },
    });
    if (plans.length < 2) throw new RemixError("REMIX_NOT_DIVERSE");

    const { projectDefaults, createProject } = await import("@/lib/video-editor/service");
    const { storeSystemAsset } = await import("@/lib/assets");
    const defaults = await projectDefaults(run.business);
    const baseTitle = (src.m.title || src.a.originalName || "Видео").replace(/\.[^.]+$/u, "").trim().slice(0, 60) || "Видео";
    const rows: RemixVariantRow[] = [];
    for (const [i, plan] of plans.entries()) {
      await stage("render", 50 + Math.round((i / plans.length) * 45));
      const row: RemixVariantRow = { recipe: plan.recipe, durationSec: plan.durationSec, captions: plan.captions, hook: plan.hook?.text ?? null, chips: plan.chips, segments: plan.segments, projectId: null, assetId: null, materialId: null, error: null };
      try {
        const buf = await renderVariant(plan, analysis, { source: file, dir, name: `v${plan.recipe}` });
        if (buf.length > VIDEO_LIMITS.maxBytes) throw new RemixError("REMIX_RENDER_FAILED");
        const out = await probe(path.join(dir, `v${plan.recipe}.mp4`));
        const title = `Ремикс · ${REMIX_VARIANT[plan.recipe].name} · ${baseTitle}`.slice(0, 120);
        const asset = await storeSystemAsset({ buf, mime: "video/mp4", name: `remix-${plan.recipe.toLowerCase()}.mp4`, source: "system", userId: run.createdBy, business: run.business });
        // the new material inherits the source's marks (people, minors, health, rights, AI permission): a remix is the same footage
        await db().update(schema.materialItems).set({
          state: "ready", orientation: "vertical", title, description: `${REMIX_VARIANT[plan.recipe].text} Из материала «${baseTitle}».`.slice(0, 1000),
          peopleState: src.m.peopleState, peopleSource: src.m.peopleSource, minorsPossible: src.m.minorsPossible, sensitive: src.m.sensitive,
          aiAllowed: src.m.aiAllowed, aiAllowedBy: src.m.aiAllowedBy, aiAllowedAt: src.m.aiAllowedAt, rights: src.m.rights, authorKind: src.m.authorKind, authorLabel: src.m.authorLabel,
        }).where(eq(schema.materialItems.id, asset.materialId));
        if (src.a.dataClass) await db().update(schema.assets).set({ dataClass: src.a.dataClass }).where(eq(schema.assets.id, asset.id));
        const duration = +Math.min(out.duration, VIDEO_LIMITS.maxTotalSeconds).toFixed(3);
        const doc = variantDoc(plan, words, defaults, { duration, language: words.length ? language : null });
        assertNoEndCard(doc);
        await stage("save", 50 + Math.round(((i + 0.8) / plans.length) * 45));
        const project = await createProject(s, { business: run.business, title, language, source: { name: `remix-${plan.recipe.toLowerCase()}.mp4`, bytes: buf.length, durationSec: duration }, doc });
        Object.assign(row, { durationSec: duration, projectId: project.id, assetId: asset.id, materialId: asset.materialId });
      } catch (e) {
        console.error("[remix] variant", plan.recipe, (e as Error)?.message ?? e);
        row.error = e instanceof RemixError ? e.code : "REMIX_RENDER_FAILED";
      }
      rows.push(row);
      const { recipe, assetId, ...data } = row;
      await db().insert(schema.remixVariants).values({ projectId: run.id, recipe, assetId, status: row.projectId ? "ready" : "failed", data });
    }
    const ok = rows.filter((r) => r.projectId).length;
    const finishedAt = new Date().toISOString();
    if (ok) await patchRun(run.id, { stage: "done", progress: 100, finishedAt }, "done");
    else await patchRun(run.id, { errorCode: "REMIX_RENDER_FAILED", finishedAt }, "failed");
  } catch (e) {
    const code = e instanceof RemixError ? e.code : "INTERNAL_ERROR";
    if (!(e instanceof RemixError)) console.error("[remix]", run.id, (e as Error)?.message ?? e);
    await patchRun(run.id, { errorCode: code, finishedAt: new Date().toISOString(), costCents }, "failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
