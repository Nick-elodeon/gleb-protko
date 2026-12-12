/**
 * The time limit of one whisper.cpp recognition of `seconds` of sound (greedy ~1× real time on 2 cores incl. the model load; the beam retry
 * capped at a fifth of the clip — whisper-local RETRY): a minute + 2.5× the sound, at least 3 min. The editor's engines, the montage build and the
 * background queue use the same limit (a 10-min video: 26 min; the background queue had no limit of its own before 12.12).
 */
export const WHISPER_TIMEOUT = { baseMs: 60_000, perSecondMs: 2_500, minMs: 180_000 } as const;
export const whisperTimeoutMs = (seconds: number) => Math.max(WHISPER_TIMEOUT.minMs, WHISPER_TIMEOUT.baseMs + Math.max(0, seconds) * WHISPER_TIMEOUT.perSecondMs);
