/**
 * Owner 15.12 («хотелось бы нажать на видео и просмотреть что я выбираю»): what the preview of a material shows next to its player —
 * the frame size, length, file size, date and the speech the server ALREADY recognised (cloud words first, then the whisper.cpp words of the
 * background queue, then the old transcript). Read-only: nothing is queued or recognised here. Access as the file itself
 * (`/api/pool/[id]/…`): `pool.read` on the business; the speech of a material with people only for those who may open its original (C2).
 * `id` is the material id or its asset id.
 */
import { and, eq, isNull, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { storedSpeech } from "@/lib/video-editor/speech-store";
import { guardWords } from "@/lib/montage/asr-guard";

export type MaterialInfo = {
  kind: string; name: string | null; width: number | null; height: number | null; durationSec: number | null; bytes: number | null; createdAt: string;
  /** recognised speech (plain text, ≤ SPEECH_MAX chars); null = nothing recognised yet / no speech / not shown to this person */
  speech: { text: string; language: string | null } | null;
  /** the video has no sound track at all (the queue marked it) */
  noSound?: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const SPEECH_MAX = 3000;

/** Timed words → one readable line (spaces before punctuation dropped), cut at `max` on a word. Pure. */
export function speechText(words: ReadonlyArray<{ text: string }>, max = SPEECH_MAX): string {
  const s = words.map((w) => w.text.trim()).filter(Boolean).join(" ").replace(/\s+([,.!?;:…])/gu, "$1").replace(/\s+/gu, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 40))}…`;
}

export async function materialInfo(s: Session, id: string): Promise<MaterialInfo | null> {
  if (!UUID.test(id)) return null;
  const M = schema.materialItems, A = schema.assets;
  const rows = await db().select({ m: M, a: A }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(or(eq(M.id, id), eq(M.assetId, id)), isNull(M.deletedAt), isNull(A.deletedAt))).limit(2);
  const hit = rows.find((r) => r.m.id === id) ?? rows[0];
  if (!hit) return null;
  const { m, a } = hit;
  if (!can(s, "pool.read", { type: "material", business: m.business })) return null;
  const base: MaterialInfo = {
    kind: a.kind, name: m.title || a.originalName || null, width: a.width ?? null, height: a.height ?? null, durationSec: a.durationSec ?? null,
    bytes: a.bytes || null, createdAt: (m.capturedAt ?? m.createdAt).toISOString(), speech: null, ...(a.transcriptSkip === "no_audio" ? { noSound: true } : {}),
  };
  if (a.kind !== "video" && a.kind !== "audio") return base;
  // the words of people speaking: as closed as the original of a material with people
  if (m.peopleState !== "none" && !can(s, "pool.read", { type: "material", business: m.business, dataClass: "C2" })) return base;
  const cloud = await db().select().from(schema.assetSpeechCloud).where(eq(schema.assetSpeechCloud.assetId, a.id)).orderBy(schema.assetSpeechCloud.createdAt);
  for (const r of cloud.reverse()) {
    const g = guardWords(r.words);
    if (!g.significant && g.words.length) return { ...base, speech: { text: speechText(g.words), language: r.language } };
  }
  const local = (await storedSpeech([a.id])).get(a.id);
  if (local?.words.length) return { ...base, speech: { text: speechText(local.words), language: local.language } };
  if (a.transcript?.trim()) return { ...base, speech: { text: speechText([{ text: a.transcript }]), language: null } };
  return base;
}
