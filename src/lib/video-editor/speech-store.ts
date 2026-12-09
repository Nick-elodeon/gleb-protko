/**
 * Stored speech of pool assets (table `asset_speech`): timed words from the server's whisper.cpp, made once — in the background queue
 * (`transcribe-asset`) or by the first montage that needed them — and reused by every later montage. The sound never leaves the server.
 */
import path from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { WHISPER_MODEL, type LocalWord } from "./whisper-local";
import { guardWords } from "@/lib/montage/asr-guard";

export type SpeechLang = "lv" | "ru" | "en";
/** Words of another engine / model are not reused (they are recognised again). */
export const WHISPER_ENGINE = `whisper.cpp:${path.basename(WHISPER_MODEL)}`;

/** Stored words per asset, only those of this engine and (when given) this language. */
export async function storedSpeech(assetIds: readonly string[], language?: string | null): Promise<Map<string, { words: LocalWord[]; language: string }>> {
  const out = new Map<string, { words: LocalWord[]; language: string }>();
  if (!assetIds.length) return out;
  const rows = await db().select().from(schema.assetSpeech).where(inArray(schema.assetSpeech.assetId, [...assetIds]));
  for (const r of rows) {
    if (r.engine !== WHISPER_ENGINE) continue;
    if (language && language !== "auto" && r.language !== language) continue;
    // 08.12: stored words pass the same loop guard before reuse; a stored loop is not reused (the caller recognises it again)
    const g = guardWords(r.words);
    if (g.significant) continue;
    out.set(r.assetId, { words: g.words, language: r.language });
  }
  return out;
}

/**
 * How many words the server already recognised per pool video (this engine, any language) — only the count, for «Новый ролик» to
 * preselect the clip that talks as the main one. A video never recognised is absent. One query, no words loaded.
 */
export async function speechWordCounts(assetIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!assetIds.length) return out;
  const rows = await db().select({ assetId: schema.assetSpeech.assetId, n: sql<number>`jsonb_array_length(${schema.assetSpeech.words})` })
    .from(schema.assetSpeech).where(and(inArray(schema.assetSpeech.assetId, [...assetIds]), eq(schema.assetSpeech.engine, WHISPER_ENGINE)));
  for (const r of rows) out.set(r.assetId, Number(r.n) || 0);
  return out;
}

export async function saveSpeech(assetId: string, language: string, words: LocalWord[]): Promise<void> {
  const row = { assetId, language, engine: WHISPER_ENGINE, words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), createdAt: new Date() };
  await db().insert(schema.assetSpeech).values(row).onConflictDoUpdate({ target: schema.assetSpeech.assetId, set: { language: row.language, engine: row.engine, words: row.words, createdAt: row.createdAt } });
}

export async function hasSpeech(assetId: string, language: string): Promise<boolean> {
  return (await storedSpeech([assetId], language)).has(assetId);
}

export const forgetSpeech = (assetId: string) => db().delete(schema.assetSpeech).where(eq(schema.assetSpeech.assetId, assetId));
