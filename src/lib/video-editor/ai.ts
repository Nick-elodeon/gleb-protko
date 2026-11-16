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
import { userActor } from "@/lib/mutate";
import { VIDEO_LIMITS } from "./limits";
import { getProject, getVersion } from "./service";
import { linesForPlanner } from "./transcript";
import { toProject } from "./doc";
import { buildTimeMap } from "@/lib/montage/time-map";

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
  const proj = toProject(doc);
  // plaques are placed on the SOURCE timeline (as in the engine), so the planner sees source times; cut words are left out
  const map = proj.cuts?.length ? buildTimeMap(doc.duration, proj.cuts) : null;
  const words = map ? doc.words.filter((w) => map.kept.some((k) => w.start >= k.sourceStart && w.end <= k.sourceEnd + 1e-6)) : doc.words;
  const hold: Record<string, number> = {};
  for (const r of doc.style.rules) if (r.hold && r.overlay !== "none") hold[r.overlay] = r.hold;
  const parsed = MontagePlannerInput.parse({
    projectId, duration: doc.duration, language, brief: input.brief,
    lines: linesForPlanner(words), brand: input.brand,
    style: { name: doc.style.name, accent: doc.style.palette.accent, hold, maxPerMinute: doc.style.maxPerMinute, minGap: doc.style.minGap },
  });
  const r = await runAgent<typeof parsed, MontagePlan>("montage_planner", { type: "video_project", id: projectId }, parsed, userActor(s.userId), {
    business: project.business, idempotencyKey: input.idempotencyKey ?? null,
  });
  if (r.mode === "manual" || !r.output) return manual((r.reason as ManualFallback["reason"]) ?? "ai_failed", r.reasonText);
  return { mode: "ai", plan: r.output, runId: r.runId, issues: r.issues ?? [] };
}
