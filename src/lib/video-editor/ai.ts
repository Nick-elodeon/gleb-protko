/**
 * The two gateway calls of the editor. Both are optional: without a key (or over budget, paused, special-category text…)
 * the result is `{ mode: "manual", reason, text }` and the editor offers the manual path (paste the text; add plaques by hand).
 * Audio is sent only after the person's explicit confirmation and is not stored. The transcript is human speech: it goes to
 * the planner only as `untrusted`, and only text and timings leave the server (no audio, no frames).
 */
import { HttpError, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { transcribeAudio, runAgent, AiUnavailable, REFUSAL_TEXT } from "@/lib/ai";
import type { RefusalReason } from "@/lib/ai";
import { MontagePlannerInput } from "@/lib/ai/agents/montage-planner";
import type { MontagePlan } from "@/lib/montage/plan-schema";
import { userActor, type Actor } from "@/lib/mutate";
import type { VideoProject } from "@/lib/db/schema";
import { VIDEO_LIMITS } from "./limits";
import { cloudAudioAllowedFor, POLAR_AUDIO_LOCAL } from "./montage-asr";
import { getProject, getVersion, stylePackFor } from "./service";
import { linesForPlanner } from "./transcript";
import { toProject, type MontageDoc } from "./doc";
import { buildTimeMap } from "@/lib/montage/time-map";
import { EdlSchema, ruleBasedEdl, type Edl } from "./edl";
import { VideoEdlInput } from "./edl-agent";
import { contactSheets, storeSheets, dropSheets, FRAME_LIMITS, type SampledFrame, type StoredSheets } from "./frames";
import { videoForPrompt } from "@/lib/content/style-pack";
import { safeDeep } from "@/lib/content/carousel/brand";

export type ManualFallback = { mode: "manual"; reason: RefusalReason | "ai_failed" | "forced"; text: string };
const manual = (reason: ManualFallback["reason"], text?: string): ManualFallback => ({ mode: "manual", reason, text: text ?? (REFUSAL_TEXT as Record<string, string>)[reason] ?? "ИИ недоступен: сделайте шаг вручную." });

export type TranscribeInput = { audio: Buffer; mime: string; seconds: number; language: "lv" | "ru" | "en" | null; consent: boolean };
export type TranscribeResult = { mode: "ai"; text: string; aiRunId: string } | ManualFallback;

export async function transcribeProject(s: Session, projectId: string, input: TranscribeInput): Promise<TranscribeResult> {
  const p = await getProject(s, projectId);
  assertCan(s, "content.write", { business: p.business }, "Недостаточно прав для монтажа видео.");
  if (!input.consent) throw new HttpError(400, "Подтвердите, что звук ролика можно отправить на расшифровку.");
  if (!input.audio.length) throw new HttpError(400, "Звук не получен.");
  if (input.audio.length > VIDEO_LIMITS.maxAudioBytes) throw new HttpError(413, "Запись слишком длинная для расшифровки.");
  if (!(input.seconds > 0) || input.seconds > VIDEO_LIMITS.maxTotalSeconds + 0.5) throw new HttpError(413, `Длительность больше ${VIDEO_LIMITS.maxTotalSeconds} с.`);
  // owner (07.12): a Polar client's voice goes to a cloud model unless the server switch MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default) — a browser's
  // `consent=1` never opens it; the person recognises the speech on the computer («Распознать»)
  if (!cloudAudioAllowedFor(p.business)) return manual("forced", POLAR_AUDIO_LOCAL);
  try {
    const r = await transcribeAudio({
      agentKey: "voice_transcriber", feature: "montage", audio: input.audio, mime: input.mime, seconds: Math.ceil(input.seconds),
      language: input.language ?? undefined, entity: { type: "video_project", id: p.id }, business: p.business, createdBy: s.userId,
    });
    const text = r.text.replace(/\s+/gu, " ").trim();
    if (!text) return manual("ai_failed", "Речь не распознана: вставьте текст ролика вручную.");
    return { mode: "ai", text, aiRunId: r.aiRunId };
  } catch (e) {
    if (e instanceof AiUnavailable) return manual(e.reason);
    return manual("ai_failed", "Расшифровка не удалась: вставьте текст ролика вручную.");
  }
}

export type PlanResult = { mode: "ai"; plan: MontagePlan; runId: string; issues: string[] } | ManualFallback;

/** Smart plaques from the STORED transcript of a version (the server reads the words itself; the client sends no text). */
export async function planProject(s: Session, projectId: string, input: { version: number; brief: string; brand?: { voice?: string; rules?: string[] }; idempotencyKey?: string }): Promise<PlanResult> {
  const { project, doc } = await getVersion(s, projectId, input.version);
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  if (!doc.words.length) throw new HttpError(400, "Сначала нужна расшифровка ролика.");
  const language = doc.speechLanguage ?? (project.speechLanguage as "lv" | "ru" | "en" | null) ?? null;
  if (!language) throw new HttpError(400, "Выберите язык речи.");
  // brand voice for the planner: the style pack's caption tone and rules + the owner's «Правки для ИИ»
  const sp = await stylePackFor(project.business);
  const brand = input.brand ?? safeDeep({ voice: sp.pack.voice.caption.tone.slice(0, 800), rules: [...sp.pack.voice.rules, ...(sp.aiNotes.trim() ? [`Правки владельца: ${sp.aiNotes.trim()}`] : [])].map((r) => r.slice(0, 300)).filter(Boolean).slice(0, 12) });
  const proj = toProject(doc);
  // plaques are placed on the SOURCE timeline (as in the engine), so the planner sees source times; cut words are left out
  const map = proj.cuts?.length ? buildTimeMap(doc.duration, proj.cuts) : null;
  const words = map ? doc.words.filter((w) => map.kept.some((k) => w.start >= k.sourceStart && w.end <= k.sourceEnd + 1e-6)) : doc.words;
  const hold: Record<string, number> = {};
  for (const r of doc.style.rules) if (r.hold && r.overlay !== "none") hold[r.overlay] = r.hold;
  const parsed = MontagePlannerInput.parse({
    projectId, duration: doc.duration, language, brief: input.brief,
    lines: linesForPlanner(words), brand,
    style: { name: doc.style.name, accent: doc.style.palette.accent, hold, maxPerMinute: doc.style.maxPerMinute, minGap: doc.style.minGap },
  });
  const r = await runAgent<typeof parsed, MontagePlan>("montage_planner", { type: "video_project", id: projectId }, parsed, userActor(s.userId), {
    business: project.business, idempotencyKey: input.idempotencyKey ?? null,
  });
  if (r.mode === "manual" || !r.output) return manual((r.reason as ManualFallback["reason"]) ?? "ai_failed", r.reasonText);
  return { mode: "ai", plan: r.output, runId: r.runId, issues: r.issues ?? [] };
}

// ------------------------------------------------------------------ AI montage (EDL)

export type EdlRequest = {
  version: number; goal: string; format: "reel" | "portrait" | "square";
  /** Frames sampled in the browser (≤ 64, small JPEG). Sent only with `peopleFree` confirmed by the person. */
  frames: SampledFrame[]; peopleFree: boolean;
  clip?: { width?: number; height?: number }; idempotencyKey?: string;
};
export type EdlResult =
  | { mode: "ai"; edl: Edl; runId: string; issues: string[]; framesSent: number; framesRefused: number }
  | (ManualFallback & { edl: Edl; framesSent: 0; framesRefused: number });

/**
 * «Смонтировать с ИИ»: frames (only those the AI gate allows) + the stored transcript + the brand style pack → one Claude
 * call → a validated EDL draft. Nothing is applied here: the editor shows the draft and the person applies or edits it.
 * Without a key / refused by a gate / invalid answer → the rule-based draft (`ruleBasedEdl`) with the reason.
 */
export async function edlProject(s: Session, projectId: string, input: EdlRequest): Promise<EdlResult> {
  const { project, doc } = await getVersion(s, projectId, input.version);
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  return edlCore({ project, doc, input, actor: userActor(s.userId), userId: s.userId });
}

/**
 * Ядро «Смонтировать с ИИ»: то же и для кнопки в редакторе (человек подтвердил кадры), и для автомонтажа из бота (`auto.ts`: кадры
 * идут только если гейт пула пропустил само видео). `ownerNote` — правка владельца к прошлой версии: идёт данными в `brand.ownerCorrections`.
 */
export async function edlCore(i: { project: VideoProject; doc: MontageDoc; input: EdlRequest; actor: Actor; userId: string | null; ownerNote?: string | null; aiAllowed?: boolean }): Promise<EdlResult> {
  const { project, doc, input } = i;
  if (input.frames.length > FRAME_LIMITS.maxFrames) throw new HttpError(413, `Не больше ${FRAME_LIMITS.maxFrames} кадров.`);
  if (input.frames.some((f) => f.jpeg.length > FRAME_LIMITS.maxFrameBytes || !(f.t >= 0) || f.t > doc.duration + 0.5)) throw new HttpError(400, "Кадры не прошли проверку (размер или время).");
  if (input.frames.length && !input.peopleFree) throw new HttpError(400, "Подтвердите, что в кадрах нет людей и ничего о здоровье, или монтируйте без кадров.");
  const projectId = project.id;
  const { pack, aiNotes } = await stylePackFor(project.business);
  const fallback = (m: ManualFallback, refused = 0): EdlResult => ({
    ...m, framesSent: 0, framesRefused: refused,
    edl: ruleBasedEdl(doc, { format: input.format, outro: pack.video.outro.endcard ? { text: pack.video.outro.text, hold: pack.video.outro.hold } : null, music: { volume: pack.video.music.volume, duck: pack.video.music.duck, duckLevel: pack.video.music.duckLevel, fadeIn: 1, fadeOut: 1.5, mood: pack.video.music.mood } }),
  });
  const language = doc.speechLanguage ?? (project.speechLanguage as "lv" | "ru" | "en" | null) ?? null;
  if (!language) throw new HttpError(400, "Выберите язык речи.");
  // Речи нет (не расшифрована или без звука) и кадров нет: ИИ решать не на чем. С кадрами монтаж возможен и без речи (автомонтаж из бота).
  if (!doc.words.length && !input.frames.length) return fallback(manual("ai_failed", "Сначала нужна расшифровка ролика: ИИ-монтаж опирается на речь. Ниже — черновик без ИИ."));
  let stored: StoredSheets = { assetIds: [], allowed: [], refused: 0, times: [] };
  if (input.frames.length) stored = await storeSheets(await contactSheets(input.frames), { business: project.business, userId: i.userId, peopleFree: input.peopleFree, aiAllowed: i.aiAllowed });
  try {
    const sheetTimes = stored.assetIds.map((id, i) => ({ id, times: stored.times[i]! })).filter((x) => stored.allowed.includes(x.id));
    const parsed = VideoEdlInput.parse({
      projectId, duration: doc.duration, language, goal: input.goal, format: input.format,
      lines: linesForPlanner(doc.words), cuts: (doc.cuts ?? []).map((c) => ({ start: c.start, end: c.end })),
      sheets: sheetTimes.map((x) => x.times), sheetAssetIds: sheetTimes.map((x) => x.id),
      clip: input.clip ?? {}, brand: safeDeep({ ...videoForPrompt(pack), ...([aiNotes.trim(), i.ownerNote?.trim() ?? ""].filter(Boolean).length ? { ownerCorrections: [aiNotes.trim(), i.ownerNote?.trim() ?? ""].filter(Boolean).join("\n") } : {}) }) as Record<string, unknown>,
    });
    const r = await runAgent<typeof parsed, Edl>("video_edl", { type: "video_project", id: projectId }, parsed, i.actor, {
      business: project.business, idempotencyKey: input.idempotencyKey ?? null,
    });
    if (r.mode === "manual" || !r.output) return fallback(manual((r.reason as ManualFallback["reason"]) ?? "ai_failed", r.reasonText), stored.refused);
    return { mode: "ai", edl: EdlSchema.parse(r.output), runId: r.runId, issues: r.issues ?? [], framesSent: sheetTimes.reduce((n, x) => n + x.times.length, 0), framesRefused: stored.refused };
  } finally {
    await dropSheets(stored.assetIds).catch(() => undefined);
  }
}
