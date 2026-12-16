/**
 * Leaf module (no imports): the speech-recognition key the owner saved in the panel, kept in memory for a short time so that the
 * synchronous `integrationStatus().stt` (env.ts) can see it. Filled by `loadSttConfig()` (stt-config.ts); a change by the owner
 * drops it at once (`setSttCache(undefined)`), another process picks it up after the TTL.
 */
export type SttProvider = "elevenlabs" | "openai";
export const STT_TTL_MS = 30_000;
type Entry = { at: number; stored: { provider: SttProvider; key: string } | null };
let entry: Entry | undefined;

export function setSttCache(stored: { provider: SttProvider; key: string } | null | undefined): void {
  entry = stored === undefined ? undefined : { at: Date.now(), stored };
}
export function sttCacheFresh(): boolean { return !!entry && Date.now() - entry.at < STT_TTL_MS; }
export function sttCached(): { provider: SttProvider; key: string } | null { return entry?.stored ?? null; }
