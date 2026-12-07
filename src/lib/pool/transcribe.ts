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
import { audioForStt } from "@/lib/video";
import { enqueue, Q } from "@/lib/queue";
import { materialAudioMayGoToCloud, type AudioBusiness } from "@/lib/polar-audio";
import { materialOfAsset } from "./gate";

export type TranscribeOutcome = "skip" | "blocked" | "done" | "transcribed" | "none";

/** One asset: transcript stored when its material's business allows the cloud. `buf`: the bytes when the caller already has them. */
export async function transcribeMaterialAudio(assetId: string, buf?: Buffer): Promise<TranscribeOutcome> {
  const a = await getAsset(assetId);
  if (!a || (a.kind !== "video" && a.kind !== "audio")) return "skip";
  const business = (await materialOfAsset(a.id))?.business ?? null;
  if (!materialAudioMayGoToCloud(business)) return "blocked";
  if (a.transcript) return "done";
  const bytes = buf ?? await assetBuffer(a);
  const tr = a.kind === "video"
    ? await transcribe(await audioForStt(bytes), "audio.mp3", "audio/mpeg", { business }).catch(() => null)
    : await transcribe(bytes, a.originalName ?? "audio.ogg", a.mime, { business }).catch(() => null);
  if (!tr) return "none";
  await db().update(schema.assets).set({ transcript: tr }).where(eq(schema.assets.id, a.id));
  return "transcribed";
}

/** The business of these materials was just set: queue the transcription of their video/audio when the new business allows it. */
export async function queueMaterialTranscription(materialIds: readonly string[], business: AudioBusiness): Promise<number> {
  if (!materialIds.length || !materialAudioMayGoToCloud(business)) return 0;
  const M = schema.materialItems;
  const rows = await db().select({ assetId: M.assetId }).from(M)
    .where(and(inArray(M.id, [...materialIds]), inArray(M.kind, ["video", "voice"]), isNull(M.deletedAt)));
  let n = 0;
  for (const r of rows) if (r.assetId) { await enqueue(Q.transcribeAsset, { assetId: r.assetId }); n++; }
  return n;
}
