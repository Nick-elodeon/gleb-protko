/**
 * Words a build or the «Новый ролик» screen recognised by a CLOUD engine (owner 13.12: every selected clip is listened to): kept in memory per
 * pool asset + speech language, so the screen's listening, the build and a second build of the same clips never send the same sound again.
 * whisper.cpp words are stored for good in `asset_speech` (speech-store.ts); this cache holds what that table does not (cloud words) and
 * lives as long as the server process (a restart only means one more recognition). Bounded: the oldest entries leave first.
 */
export type CachedWord = { text: string; start: number; end: number };
type Entry = { words: CachedWord[]; language: string; engine: string; at: number };

const MAX = 200;
const g = globalThis as unknown as { __gpSpeechCache?: Map<string, Entry> };
const cache = () => (g.__gpSpeechCache ??= new Map());
const keyOf = (assetId: string, language: string | null | undefined) => `${assetId}|${language ?? "auto"}`;

export function cachedSpeech(assetId: string, language: string | null | undefined): Entry | null {
  return cache().get(keyOf(assetId, language)) ?? null;
}

export function rememberSpeech(assetId: string, language: string | null | undefined, words: readonly CachedWord[], engine: string, heardLanguage?: string | null): void {
  const c = cache();
  const k = keyOf(assetId, language);
  c.delete(k);
  c.set(k, { words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), language: heardLanguage ?? language ?? "auto", engine, at: Date.now() });
  while (c.size > MAX) c.delete(c.keys().next().value as string);
}

/** Tests: a clean cache. */
export function clearSpeechCache(): void { cache().clear(); }
