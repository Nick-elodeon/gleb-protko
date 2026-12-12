/**
 * Background pre-recognition of pool videos and voice files (owner 07.12): when a material gets a business, its speech is recognised on OUR
 * server by the same whisper.cpp the montage uses (timed words → table `asset_speech`), so a montage later reuses them instead of waiting.
 *  - one file at a time (queue `transcribe-asset`, worker concurrency 1; one whisper process on the server — `withWhisperSlot`, background
 *    after montage); only files that have a sound track; one job per asset;
 *  - the sound stays on the server, so both brands are allowed; «Общее» (no business) is never queued — it may be a Polar client;
 *  - the plain `assets.transcript` (posts, studio send it to cloud models) is filled from the words ONLY where the cloud gate allows it
 *    (`materialAudioMayGoToCloud`: HomeStory; Polar unless MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default)). The gate is not changed.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { getAsset } from "@/lib/assets";
import { objectToFile } from "@/lib/storage";
import { speechPcmFromFile } from "@/lib/video";
import { enqueue, Q } from "@/lib/queue";
import { materialAudioMayGoToCloud, type AudioBusiness } from "@/lib/polar-audio";
import { materialOfAsset } from "./gate";
import { WhisperAborted, whisperAvailable, whisperWordsRaw, withWhisperSlot } from "@/lib/video-editor/whisper-local";
import { whisperTimeoutMs } from "@/lib/video-editor/whisper-timeout";
import { hasSpeech, partialSpeech, saveSpeech, savePartialSpeech, storedSpeech, type SpeechLang } from "@/lib/video-editor/speech-store";

export type TranscribeOutcome = "skip" | "blocked" | "done" | "transcribed" | "none" | "silent";

/** The one worker of `transcribe-asset` runs one file at a time (localConcurrency 1, batchSize 1) — see worker/index.ts. */
export const TRANSCRIBE_WORKER = { localConcurrency: 1, batchSize: 1 } as const;
/** A background file stopped this many times for interactive jobs runs to the end the next time (never starved forever). */
export const TRANSCRIBE_MAX_PREEMPTIONS = 3;
/** One job per asset: the same asset queued again inside this window (a second click, a brand re-assigned) creates no second job. */
export const TRANSCRIBE_DEDUPE_SECONDS = 6 * 3600;

/** The speech language of a brand — the same one «Ролик из материалов» preselects (first language of the brand, lv by default). */
export async function speechLanguageOf(business: "polar" | "homestory"): Promise<SpeechLang> {
  const { getBrand } = await import("@/lib/posts");
  const l = (await getBrand(business).catch(() => null))?.defaultLanguages?.[0];
  return l === "ru" || l === "en" || l === "lv" ? l : "lv";
}

/** Words are stored and the cloud gate allows the plain transcript (posts, studio): make it from the words, no recognition. */
async function fillTranscriptFromWords(assetId: string, business: "polar" | "homestory", words: readonly { text: string }[], current: string | null): Promise<void> {
  if (current || !materialAudioMayGoToCloud(business)) return;
  const text = words.map((w) => w.text).join(" ").trim();
  if (text) await db().update(schema.assets).set({ transcript: text }).where(eq(schema.assets.id, assetId));
}

/** One asset: timed words stored (and the plain transcript where the cloud gate allows it). */
export async function transcribeMaterialAudio(assetId: string): Promise<TranscribeOutcome> {
  const a = await getAsset(assetId);
  if (!a || (a.kind !== "video" && a.kind !== "audio")) return "skip";
  const business = (await materialOfAsset(a.id))?.business ?? null;
  if (business !== "homestory" && business !== "polar") return "blocked";
  const language = await speechLanguageOf(business);
  if (a.transcriptSkip) return "silent";
  const have = (await storedSpeech([a.id], language)).get(a.id);
  if (have) { await fillTranscriptFromWords(a.id, business, have.words, a.transcript); return "done"; } // a montage (or an earlier job) made the words
  if (!(await whisperAvailable())) return "none";
  // Everything heavy happens INSIDE the whisper slot (background waits behind montages): the file goes to disk (never into memory), ffmpeg
  // reads it from there, whisper.cpp runs, the temp file is removed.
  type R = { kind: "silent" } | { kind: "stored" } | { kind: "words"; words: { text: string; start: number; end: number }[] };
  // A person never waits behind this file (10.12): the slot does not start it while a caption / montage job waits, and a run going on when
  // one starts waiting is stopped (whisper.cpp killed) and tried again once the person is served. After TRANSCRIBE_MAX_PREEMPTIONS stops
  // the file runs to the end (the background is never starved forever).
  const attempt = (preemptible: boolean) => withWhisperSlot("background", async (signal): Promise<R> => {
    if (await hasSpeech(a.id, language)) return { kind: "stored" };
    const dir = await mkdtemp(path.join(tmpdir(), "tr-"));
    try {
      const file = await objectToFile(a.storageKey, dir);
      if (signal.aborted) throw signal.reason;
      const sound = await speechPcmFromFile(file, a.kind === "audio");
      if (!sound) return { kind: "silent" }; // no sound track (or nothing but a click)
      // a long video (up to 10 min, an edited reel) gets a limit scaled to its length; the pass log goes to the worker log
      // a long one goes piece by piece, each stored as it is done: stopped for a person's build, it loses nothing — the build takes the
      // decoded pieces over (main-speech.ts), and this queue goes on from where it stopped next time
      const seconds = sound.length / 16_000, t0 = Date.now(), timeoutMs = whisperTimeoutMs(seconds);
      const resume = await partialSpeech(a.id, language).catch(() => null);
      const r = await whisperWordsRaw(sound, 16_000, language, { signal, timeoutMs, budgetMs: timeoutMs, resume, log: (l) => console.log(`[transcribe] ${a.id}: ${l}`),
        onPiece: (upTo, words) => savePartialSpeech(a.id, language, upTo, words).catch(() => undefined) });
      console.log(`[transcribe] ${a.id}: ${seconds.toFixed(0)} s of sound → ${r.words.length} words in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      // stored INSIDE the slot: a build waiting for the slot finds them the moment it gets it (no second run of the same file)
      await saveSpeech(a.id, language, r.words);
      return { kind: "words", words: r.words };
    } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  }, { preemptible });
  let r: R | null = null;
  for (let k = 0; ; k++) {
    try { r = await attempt(k < TRANSCRIBE_MAX_PREEMPTIONS); break; }
    catch (e) {
      if (e instanceof WhisperAborted && e.message === "PREEMPTED") { console.log(`[transcribe] ${a.id}: paused for an interactive job (${k + 1})`); continue; }
      console.error("[transcribe] whisper", (e as Error).message); r = null; break;
    }
  }
  if (!r) return "none";
  if (r.kind === "silent") { // remember why, so it is never tried again
    await db().update(schema.assets).set({ transcriptSkip: "no_audio" }).where(eq(schema.assets.id, a.id));
    return "silent";
  }
  if (r.kind === "stored") { const w = (await storedSpeech([a.id], language)).get(a.id); if (w) await fillTranscriptFromWords(a.id, business, w.words, a.transcript); return "done"; }
  await fillTranscriptFromWords(a.id, business, r.words, a.transcript);
  return "transcribed";
}

/** Queues one asset (one job per asset, never a second while one is waiting); false when the job already exists. */
export async function enqueueAssetTranscription(assetId: string): Promise<boolean> {
  const id = await enqueue(Q.transcribeAsset, { assetId }, { singletonKey: `transcribe:${assetId}`, singletonSeconds: TRANSCRIBE_DEDUPE_SECONDS });
  return !!id;
}

/** Ingest of a file: queue its recognition (never run it inline: ingest runs two files at once) when its business already allows it. */
export async function queueAssetTranscriptionIfAllowed(assetId: string): Promise<boolean> {
  const a = await getAsset(assetId);
  if (!a || (a.kind !== "video" && a.kind !== "audio") || a.transcriptSkip) return false;
  const business = (await materialOfAsset(a.id))?.business ?? null;
  if (business !== "homestory" && business !== "polar") return false;
  if (await hasSpeech(a.id, await speechLanguageOf(business))) return false;
  return enqueueAssetTranscription(a.id);
}

/**
 * The business of these materials was just set (single, bulk, bot brand button) or a file came in with a brand: queue the recognition of
 * their video/voice. Only files that can have speech and still need it go to the queue: not photos, not assets whose words are stored
 * (in this language), not videos known to be silent. Returns how many files went to recognition.
 */
export async function queueMaterialTranscription(materialIds: readonly string[], business: AudioBusiness): Promise<number> {
  if (!materialIds.length || (business !== "homestory" && business !== "polar")) return 0;
  const M = schema.materialItems, A = schema.assets;
  const rows = await db().select({ assetId: M.assetId, skip: A.transcriptSkip, transcript: A.transcript }).from(M)
    .innerJoin(A, eq(A.id, M.assetId))
    .where(and(inArray(M.id, [...materialIds]), inArray(M.kind, ["video", "voice"]), isNull(M.deletedAt)));
  const stored = await storedSpeech(rows.flatMap((r) => (r.assetId ? [r.assetId] : [])), await speechLanguageOf(business));
  const seen = new Set<string>();
  let n = 0;
  for (const r of rows) {
    if (!r.assetId || seen.has(r.assetId) || r.skip) continue;
    seen.add(r.assetId);
    const have = stored.get(r.assetId);
    if (have) { await fillTranscriptFromWords(r.assetId, business, have.words, r.transcript); continue; } // words exist: no job, but the plain transcript still comes

    if (await enqueueAssetTranscription(r.assetId)) n++;
  }
  return n;
}
