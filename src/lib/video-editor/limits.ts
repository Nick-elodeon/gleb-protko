/** Limits of the video editor (SA had 100 MB / 60 s; owner 08.12: his Reels run 70+ s — 3 min, 300 MB). Pure: used by the page and the tests. */
export const VIDEO_LIMITS = {
  maxFiles: 3,
  maxBytes: 300 * 1024 * 1024,
  maxTotalSeconds: 180,
  /** An already-edited video opened WHOLE (owner 12.12: a 4:19 reel with «не резать» was refused): «не резать», «Только титры», a post's
   *  video, the editor itself. Backed by the pipeline on the 2-core server: the whole draft is re-encoded from the 1080×1920 proxy (≈ 2–4×
   *  real time, with progress), its bitrate is capped so 10 min stay under `maxBytes`, the speech of > 3 min goes to whisper.cpp / Gemini in
   *  pieces, and the browser export caps its bitrate so the file stays under `maxExportBytes`. */
  maxWholeSeconds: 600,
  /** Gemini transcription accepts a short mono recording only (gateway: 8 MB). 16 kHz 16-bit mono ≈ 1.9 MB per minute. */
  maxAudioBytes: 6 * 1024 * 1024,
  /** The clip's sound sent to our server for recognition (16 kHz mono WAV): the whole editor limit + a margin (08.12: was 62 s, so a
   *  71 s clip silently fell back to the in-browser Whisper — «модель загружается» for minutes). 182 s ≈ 5.8 MB < maxAudioBytes. */
  maxSpeechSeconds: 182,
  /** The clip's sound our server takes for recognition (the editor's «Титры»): a whole video (`maxWholeSeconds`) + a margin; past
   *  `maxSpeechSeconds` it goes to whisper.cpp / Gemini in pieces, never to the one-shot cloud call. 602 s ≈ 19 MB of WAV. */
  maxServerSpeechSeconds: 602,
  /** Upload of the exported MP4 to the library. */
  maxExportBytes: 200 * 1024 * 1024,
  /** Versions kept per project (oldest are removed). */
  maxVersions: 60,
  /** One stored montage document, JSON bytes. */
  /** 4 MB: a Claude montage carries the code of up to 40 animations (≈ 30 KB source + compiled JS each). */
  maxDocBytes: 4_000_000,
} as const;

export const ACCEPTED_VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/i;

export type SourceInfo = { name: string; type?: string; bytes: number; seconds?: number | null };
export type SourceProblem = { code: "empty" | "too_many" | "too_big" | "not_video" | "too_long" | "zero_length"; file?: string; text: string };

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} МБ`;

/**
 * Checks the picked files before anything is read. Durations are checked once they are known (`seconds`);
 * a file whose duration is still unknown passes here and is checked again after the metadata loads.
 */
export function checkSources(files: SourceInfo[], limits = VIDEO_LIMITS): SourceProblem[] {
  const out: SourceProblem[] = [];
  if (!files.length) return [{ code: "empty", text: "Выберите видеофайл." }];
  if (files.length > limits.maxFiles) out.push({ code: "too_many", text: `Можно не больше ${limits.maxFiles} файлов за раз.` });
  for (const f of files) {
    if (!(f.type ?? "").startsWith("video/") && !ACCEPTED_VIDEO_EXT.test(f.name)) out.push({ code: "not_video", file: f.name, text: `«${f.name}»: это не видео. Подойдут MP4, MOV, M4V, WebM.` });
    if (f.bytes <= 0) out.push({ code: "zero_length", file: f.name, text: `«${f.name}»: файл пустой.` });
    if (f.bytes > limits.maxBytes) out.push({ code: "too_big", file: f.name, text: `«${f.name}»: ${mb(f.bytes)}, максимум ${mb(limits.maxBytes)}.` });
  }
  const known = files.filter((f) => typeof f.seconds === "number" && Number.isFinite(f.seconds));
  const total = known.reduce((n, f) => n + (f.seconds as number), 0);
  if (known.length && total > limits.maxTotalSeconds + 0.05) out.push({ code: "too_long", text: `Сумма длительностей ${Math.round(total)} с, максимум ${limits.maxTotalSeconds} с.` });
  return out;
}

/** SA acceptance: the exported file may differ from the preview timeline by at most 5 %. */
export const EXPORT_TOLERANCE = 0.05;
export function exportMatchesPreview(actualSeconds: number, expectedSeconds: number): boolean {
  if (!(expectedSeconds > 0) || !Number.isFinite(actualSeconds)) return false;
  return Math.abs(actualSeconds - expectedSeconds) / expectedSeconds <= EXPORT_TOLERANCE;
}
