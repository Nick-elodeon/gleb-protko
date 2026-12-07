/**
 * Transcripts of pool videos and voice/audio files (cloud STT, stt.ts), by the business of the material (owner 07.12):
 *  - on ingest only when the business is already known and allowed (`materialAudioMayGoToCloud`): a bot batch is ingested before the
 *    brand button is tapped, so its business is null then and nothing is sent;
 *  - when the business is set later (bot keyboard `setBatchAnswers`, the panel `patchMaterial`), the transcription is queued then;
 *    Polar stays off unless MONTAGE_CLOUD_ASR_POLAR=1, «Общее» stays untranscribed.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getAsset, assetBuffer } from "@/lib/assets";
import { transcribe } from "@/lib/stt";
import { audioForSttIfAny } from "@/lib/video";
import { enqueue, Q } from "@/lib/queue";
import { materialAudioMayGoToCloud, type AudioBusiness } from "@/lib/polar-audio";
import { materialOfAsset } from "./gate";

export type TranscribeOutcome = "skip" | "blocked" | "done" | "transcribed" | "none" | "silent";

/** The one worker of `transcribe-asset` runs one file at a time (localConcurrency 1, batchSize 1) — see worker/index.ts. */
export const TRANSCRIBE_WORKER = { localConcurrency: 1, batchSize: 1 } as const;
/** One job per asset: the same asset queued again inside this window (a second click, a brand re-assigned) creates no second job. */
export const TRANSCRIBE_DEDUPE_SECONDS = 6 * 3600;

/** One asset: transcript stored when its material's business allows the cloud. `buf`: the bytes when the caller already has them. */
export async function transcribeMaterialAudio(assetId: string, buf?: Buffer): Promise<TranscribeOutcome> {
  const a = await getAsset(assetId);
  if (!a || (a.kind !== "video" && a.kind !== "audio")) return "skip";
  const business = (await materialOfAsset(a.id))?.business ?? null;
  if (!materialAudioMayGoToCloud(business)) return "blocked";
  if (a.transcript) return "done";
  if (a.transcriptSkip) return "silent";
  const bytes = buf ?? await assetBuffer(a);
  let tr: string | null;
  if (a.kind === "video") {
    const sound = await audioForSttIfAny(bytes).catch(() => undefined);
    if (sound === null) { // no audio stream: nothing to recognise, remember why so it is never tried again
      await db().update(schema.assets).set({ transcriptSkip: "no_audio" }).where(eq(schema.assets.id, a.id));
      return "silent";
    }
    tr = sound ? await transcribe(sound, "audio.mp3", "audio/mpeg", { business }).catch(() => null) : null;
  } else tr = await transcribe(bytes, a.originalName ?? "audio.ogg", a.mime, { business }).catch(() => null);
  if (!tr) return "none";
  await db().update(schema.assets).set({ transcript: tr }).where(eq(schema.assets.id, a.id));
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
  if (!a || (a.kind !== "video" && a.kind !== "audio") || a.transcript || a.transcriptSkip) return false;
  if (!materialAudioMayGoToCloud((await materialOfAsset(a.id))?.business ?? null)) return false;
  return enqueueAssetTranscription(a.id);
}

/**
 * The business of these materials was just set (single, bulk, bot brand button) or a file came in with a brand: queue the transcription of
 * their video/voice when the business allows it. Only files that can have speech and still need it go to the queue: not photos, not
 * assets with a transcript, not videos known to be silent. Returns how many files went to recognition.
 */
export async function queueMaterialTranscription(materialIds: readonly string[], business: AudioBusiness): Promise<number> {
  if (!materialIds.length || !materialAudioMayGoToCloud(business)) return 0;
  const M = schema.materialItems, A = schema.assets;
  const rows = await db().select({ assetId: M.assetId, transcript: A.transcript, skip: A.transcriptSkip }).from(M)
    .innerJoin(A, eq(A.id, M.assetId))
    .where(and(inArray(M.id, [...materialIds]), inArray(M.kind, ["video", "voice"]), isNull(M.deletedAt)));
  const seen = new Set<string>();
  let n = 0;
  for (const r of rows) {
    if (!r.assetId || seen.has(r.assetId) || r.transcript || r.skip) continue;
    seen.add(r.assetId);
    if (await enqueueAssetTranscription(r.assetId)) n++;
  }
  return n;
}
