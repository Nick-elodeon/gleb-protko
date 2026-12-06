// CAP1: constants and pure helpers shared by the browser (chunking, WAV) and the route (validation, prompt). No browser or server imports.

/** The audio the browser sends: mono 16 kHz 16-bit PCM WAV, split into pieces of at most this many seconds. */
export const CLOUD_ASR_SAMPLE_RATE = 16_000;
export const CLOUD_ASR_CHUNK_TARGET_SEC = 75;
export const CLOUD_ASR_CHUNK_MAX_SEC = 100;
/** Longer videos keep the on-device captions (the cost and wait grow with length). */
export const CLOUD_ASR_MAX_VIDEO_SEC = 600;
export const CLOUD_ASR_MAX_WAV_BYTES = 44 + CLOUD_ASR_CHUNK_MAX_SEC * CLOUD_ASR_SAMPLE_RATE * 2;

export type WavInfo = { sampleRate: number; channels: number; bits: number; dataBytes: number; seconds: number };

/** Reads a canonical 44-byte-header PCM WAV. Returns null for anything else (the route accepts only what the browser makes). */
export function readWavHeader(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data') return null;
  if (view.getUint16(20, true) !== 1) return null;
  const channels = view.getUint16(22, true), sampleRate = view.getUint32(24, true), bits = view.getUint16(34, true), dataBytes = view.getUint32(40, true);
  if (channels !== 1 || bits !== 16 || sampleRate !== CLOUD_ASR_SAMPLE_RATE) return null;
  if (dataBytes !== bytes.length - 44) return null;
  return { sampleRate, channels, bits, dataBytes, seconds: dataBytes / (sampleRate * channels * (bits / 8)) };
}

export const CLOUD_ASR_LANGUAGES = ['ru', 'lv', 'en'] as const;
export type CloudAsrLanguage = typeof CLOUD_ASR_LANGUAGES[number];
