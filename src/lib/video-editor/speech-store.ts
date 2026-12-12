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

export const forgetSpeech = async (assetId: string) => {
  await db().delete(schema.assetSpeech).where(eq(schema.assetSpeech.assetId, assetId));
  await db().delete(schema.assetSpeechCloud).where(eq(schema.assetSpeechCloud.assetId, assetId));
};

// ------------------------------------------------------------------ cloud words (owner 13.12)

/** The engine tag of stored cloud words. */
export const cloudEngineTag = (engine: string) => `cloud:${engine.replace(/^cloud:/u, "")}`.slice(0, 200);

/**
 * Words a CLOUD engine gave for these assets in this language (table `asset_speech_cloud`): the captions engine's words, preferred over
 * whisper's whenever present (owner 13.12). The same loop guard as the whisper words.
 */
export async function storedCloudSpeech(assetIds: readonly string[], language: string | null | undefined): Promise<Map<string, { words: LocalWord[]; language: string; engine: string }>> {
  const out = new Map<string, { words: LocalWord[]; language: string; engine: string }>();
  if (!assetIds.length || !language || language === "auto") return out;
  const rows = await db().select().from(schema.assetSpeechCloud).where(and(inArray(schema.assetSpeechCloud.assetId, [...assetIds]), eq(schema.assetSpeechCloud.language, language)));
  for (const r of rows) {
    const g = guardWords(r.words);
    if (g.significant || !g.words.length) continue;
    out.set(r.assetId, { words: g.words, language: r.language, engine: r.engine });
  }
  return out;
}

/** Cloud words of one asset + language are kept (a new recognition replaces the old one of the same language; whisper rows are untouched). */
export async function saveCloudSpeech(assetId: string, language: string, engine: string, words: readonly LocalWord[]): Promise<void> {
  const row = { assetId, language, engine: cloudEngineTag(engine), words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), createdAt: new Date() };
  await db().insert(schema.assetSpeechCloud).values(row).onConflictDoUpdate({ target: [schema.assetSpeechCloud.assetId, schema.assetSpeechCloud.language], set: { engine: row.engine, words: row.words, createdAt: row.createdAt } });
}

/**
 * The words decoded so far of a long clip (whisper-plan.ts: piece by piece), kept in the same row under a «partial» engine name, so a stopped
 * run — the background queue stopped for a person's build, a build at its limit — never loses them: the next run (the build taking over
 * the same file, or the queue again) goes on from `upTo`. Never overwrites complete words; never read as complete (`storedSpeech`).
 */
const PARTIAL = `${WHISPER_ENGINE}#partial@`;
export async function savePartialSpeech(assetId: string, language: string, upTo: number, words: readonly LocalWord[]): Promise<void> {
  const row = { assetId, language, engine: `${PARTIAL}${upTo.toFixed(3)}`, words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), createdAt: new Date() };
  await db().insert(schema.assetSpeech).values(row).onConflictDoUpdate({ target: schema.assetSpeech.assetId, set: { language: row.language, engine: row.engine, words: row.words, createdAt: row.createdAt },
    setWhere: sql`${schema.assetSpeech.engine} <> ${WHISPER_ENGINE}` });
}

/** The partial words of this asset in this language (this engine), or null. */
export async function partialSpeech(assetId: string, language: string): Promise<{ upTo: number; words: LocalWord[] } | null> {
  const [r] = await db().select().from(schema.assetSpeech).where(eq(schema.assetSpeech.assetId, assetId)).limit(1);
  if (!r || r.language !== language || !r.engine.startsWith(PARTIAL)) return null;
  const upTo = Number(r.engine.slice(PARTIAL.length));
  return Number.isFinite(upTo) && upTo > 0 ? { upTo, words: r.words as LocalWord[] } : null;
}
