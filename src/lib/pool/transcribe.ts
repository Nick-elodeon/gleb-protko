/**
 * Background pre-recognition of pool videos and voice files (owner 07.12): when a material gets a business, its speech is recognised on OUR
 * server by the same whisper.cpp the montage uses (timed words → table `asset_speech`), so a montage later reuses them instead of waiting.
 *  - one file at a time (queue `transcribe-asset`, worker concurrency 1; one whisper process on the server — `withWhisperSlot`, background
 *    after montage); only files that have a sound track; one job per asset;
 *  - the sound stays on the server, so both brands are allowed; «Общее» (no business) is never queued — it may be a Polar client;
 *  - the plain `assets.transcript` (posts, studio send it to cloud models) is filled from the words ONLY where the cloud gate allows it
 *    (`materialAudioMayGoToCloud`: HomeStory; Polar only with MONTAGE_CLOUD_ASR_POLAR=1). The gate is not changed.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getAsset, assetBuffer } from "@/lib/assets";
import { speechPcmIfAny } from "@/lib/video";
import { enqueue, Q } from "@/lib/queue";
import { materialAudioMayGoToCloud, type AudioBusiness } from "@/lib/polar-audio";
import { materialOfAsset } from "./gate";
import { whisperAvailable, whisperWordsRaw, withWhisperSlot } from "@/lib/video-editor/whisper-local";
import { hasSpeech, saveSpeech, storedSpeech, type SpeechLang } from "@/lib/video-editor/speech-store";

export type TranscribeOutcome = "skip" | "blocked" | "done" | "transcribed" | "none" | "silent";

/** The one worker of `transcribe-asset` runs one file at a time (localConcurrency 1, batchSize 1) — see worker/index.ts. */
export const TRANSCRIBE_WORKER = { localConcurrency: 1, batchSize: 1 } as const;
/** One job per asset: the same asset queued again inside this window (a second click, a brand re-assigned) creates no second job. */
export const TRANSCRIBE_DEDUPE_SECONDS = 6 * 3600;

/** The speech language of a brand — the same one «Ролик из материалов» preselects (first language of the brand, lv by default). */
export async function speechLanguageOf(business: "polar" | "homestory"): Promise<SpeechLang> {
  const { getBrand } = await import("@/lib/posts");
  const l = (await getBrand(business).catch(() => null))?.defaultLanguages?.[0];
  return l === "ru" || l === "en" || l === "lv" ? l : "lv";
}

/** One asset: timed words stored (and the plain transcript where the cloud gate allows it). `buf`: the bytes when the caller already has them. */
export async function transcribeMaterialAudio(assetId: string, buf?: Buffer): Promise<TranscribeOutcome> {
  const a = await getAsset(assetId);
  if (!a || (a.kind !== "video" && a.kind !== "audio")) return "skip";
  const business = (await materialOfAsset(a.id))?.business ?? null;
  if (business !== "homestory" && business !== "polar") return "blocked";
  const language = await speechLanguageOf(business);
  if (a.transcriptSkip) return "silent";
  if (await hasSpeech(a.id, language)) return "done"; // a montage (or an earlier job) already made the words
  if (!(await whisperAvailable())) return "none";
  const sound = await speechPcmIfAny(buf ?? await assetBuffer(a), a.kind === "audio").catch(() => undefined);
  if (sound === null) { // no sound track (or nothing but a click): nothing to recognise, remember why so it is never tried again
    await db().update(schema.assets).set({ transcriptSkip: "no_audio" }).where(eq(schema.assets.id, a.id));
    return "silent";
  }
  if (!sound) return "none";
  // background: waits for a running montage, never runs beside it; a montage that made the words meanwhile makes this job a no-op
  const r = await withWhisperSlot("background", async () => (await hasSpeech(a.id, language)) ? null : whisperWordsRaw(sound, 16_000, language)).catch((e) => { console.error("[transcribe] whisper", (e as Error).message); return undefined; });
  if (r === undefined) return "none";
  if (r === null) return "done";
  await saveSpeech(a.id, language, r.words);
  const text = r.words.map((w) => w.text).join(" ").trim();
  if (text && !a.transcript && materialAudioMayGoToCloud(business)) await db().update(schema.assets).set({ transcript: text }).where(eq(schema.assets.id, a.id));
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
  const rows = await db().select({ assetId: M.assetId, skip: A.transcriptSkip }).from(M)
    .innerJoin(A, eq(A.id, M.assetId))
    .where(and(inArray(M.id, [...materialIds]), inArray(M.kind, ["video", "voice"]), isNull(M.deletedAt)));
  const stored = await storedSpeech(rows.flatMap((r) => (r.assetId ? [r.assetId] : [])), await speechLanguageOf(business));
  const seen = new Set<string>();
  let n = 0;
  for (const r of rows) {
    if (!r.assetId || seen.has(r.assetId) || stored.has(r.assetId) || r.skip) continue;
    seen.add(r.assetId);
    if (await enqueueAssetTranscription(r.assetId)) n++;
  }
  return n;
}
