/**
 * Speech of a montage project's source video on OUR server (owner 08.12, «только титры»): the words come from the stored background
 * recognition of that pool video (`asset_speech`) when it exists, else whisper.cpp runs on the server for it right now (the same model
 * the background queue uses) and the words are stored for every later montage. The sound never leaves the server, so both brands are
 * allowed — the cloud gate (MONTAGE_CLOUD_ASR_POLAR) is not involved and not changed.
 */
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan, can } from "@/lib/auth/can";
import { getAsset } from "@/lib/assets";
import { materialOfAsset } from "@/lib/pool/gate";
import { getProject } from "./service";
import { saveSpeech, storedSpeech, type SpeechLang } from "./speech-store";
import { whisperAvailable, whisperWordsRaw, withWhisperSlot, type LocalWord } from "./whisper-local";

/** The pool video behind this project, checked: a video material of the project's business (or «Общее»), readable by this person. */
async function sourceOf(s: Session, projectId: string, assetId: string) {
  const project = await getProject(s, projectId);
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const m = await materialOfAsset(assetId);
  if (!m || m.kind !== "video" || (m.business && m.business !== project.business) || !can(s, "pool.read", { type: "material", business: m.business })) throw new HttpError(404, "Исходное видео не найдено в материалах.");
  const a = await getAsset(assetId);
  if (!a || a.kind !== "video") throw new HttpError(404, "Исходное видео не найдено в материалах.");
  return a;
}

export type ProjectSpeechState = { words: LocalWord[] } | { silent: true } | { words: null; running?: boolean; error?: string };

/**
 * Server recognitions in flight in this process (one per video and language): a recognition takes minutes, longer than a proxy keeps one
 * request open, so POST starts it and the browser asks GET until the words (or the reason) are there.
 */
const inFlight = new Map<string, { done: boolean; silent?: boolean; error?: string; at: number }>();
const flightKey = (assetId: string, language: string, fresh = false) => `${assetId}:${language}${fresh ? ":fresh" : ""}`;

/** The state of the project's source video speech in this language: stored words, silent, running here, or a failure of the last run. */
export async function storedProjectSpeech(s: Session, projectId: string, assetId: string, language: SpeechLang, opts: { fresh?: boolean } = {}): Promise<ProjectSpeechState> {
  const a = await sourceOf(s, projectId, assetId);
  if (a.transcriptSkip === "no_audio") return { silent: true };
  // a fresh re-recognition (the browser's words failed the loop guard): only its own result counts, never the words stored before it
  const fresh = opts.fresh ? inFlight.get(flightKey(a.id, language, true)) : undefined;
  if (fresh && !fresh.done) return { words: null, running: true };
  if (fresh?.silent) return { silent: true };
  if (fresh?.error) return { words: null, error: fresh.error };
  const have = (await storedSpeech([a.id], language)).get(a.id);
  if (have) return { words: have.words };
  const f = inFlight.get(flightKey(a.id, language));
  if (f?.silent) return { silent: true };
  if (f && !f.done) return { words: null, running: true };
  if (f?.error) return { words: null, error: f.error };
  return { words: null };
}

/**
 * whisper.cpp on the server for the project's source video (montage priority: before the background queue); the words are stored for
 * every later montage. Returns at once: the stored words when they exist, else `running` — the browser asks GET for the result.
 */
export async function recogniseProjectSpeech(s: Session, projectId: string, assetId: string, language: SpeechLang, opts: { fresh?: boolean } = {}): Promise<ProjectSpeechState> {
  const a = await sourceOf(s, projectId, assetId);
  if (a.transcriptSkip === "no_audio") return { silent: true };
  const have = opts.fresh ? undefined : (await storedSpeech([a.id], language)).get(a.id);
  if (have) return { words: have.words };
  const key = flightKey(a.id, language, opts.fresh);
  const cur = inFlight.get(key);
  if (cur && !cur.done) return { words: null, running: true };
  if (!(await whisperAvailable())) throw new HttpError(503, "Распознавание речи на сервере сейчас недоступно.");
  const entry: { done: boolean; silent?: boolean; error?: string; at: number } = { done: false, at: Date.now() };
  inFlight.set(key, entry);
  void runServerRecognition(a.id, a.storageKey, language, Boolean(opts.fresh)).then((words) => {
    if (!words?.length) entry.silent = true;
  }, (e) => { console.error("[project-speech] whisper", (e as Error).message); entry.error = "Сервер не смог распознать речь этого видео."; })
    .finally(() => { entry.done = true; for (const [k, v] of inFlight) if (v.done && Date.now() - v.at > 3_600_000) inFlight.delete(k); });
  return { words: null, running: true };
}

/** `beam`: the fresh re-recognition — beam search from the start (the loop guard rejected what was heard before). */
async function runServerRecognition(assetId: string, storageKey: string, language: SpeechLang, beam: boolean): Promise<LocalWord[] | null> {
  const { objectToFile } = await import("@/lib/storage");
  const { speechPcmFromFile } = await import("@/lib/video");
  const words = await withWhisperSlot("montage", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ps-"));
    try {
      const file = await objectToFile(storageKey, dir);
      const sound = await speechPcmFromFile(file);
      if (!sound) return null;
      return (await whisperWordsRaw(sound, 16_000, language, { beam })).words;
    } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  });
  if (words?.length) await saveSpeech(assetId, language, words);
  return words;
}
