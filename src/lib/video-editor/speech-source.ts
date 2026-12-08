/**
 * Where the words of a montage come from (owner 08.12: «хочу только титры» kept failing with «нет расшифровки речи»). One order for
 * every entry point — «Только титры», «Сделать титры» in «Титры», the automatic montage that opens without words:
 *   1. the words our server already recognised for this pool video (background queue / an earlier montage) — instant;
 *   2. recognition in this browser (WebGPU Whisper, large-v3-turbo for Latvian) — as the editor always did;
 *   3. when this browser cannot (no WebGPU, the model would not load…) and the video is on our server: whisper.cpp there.
 * The sound never goes to a cloud model here (that gate is elsewhere and unchanged). Pure: the steps are injected, the tests drive it.
 */
import { fillSpans, guardWords, type GuardSpan } from "@/lib/montage/asr-guard";

export type HeardWord = { text: string; start: number; end: number };
export type SpeechOutcome =
  /** `unrecognised`: stretches the loop guard dropped and nothing could fill («не распознано») */
  | { kind: "words"; words: HeardWord[]; via: "stored" | "device" | "server"; unrecognised?: GuardSpan[] }
  /** the recording has no speech (or no sound at all): say so plainly, never a montage error */
  | { kind: "silent" }
  /** nothing could recognise it: `message` says what to do next */
  | { kind: "failed"; message: string }
  | { kind: "stopped" };

export type DeviceResult = { words: HeardWord[] } | { error: unknown; aborted?: boolean };
export type ServerResult = { words: HeardWord[] | null; running?: boolean; error?: string } | { silent: true };

export async function obtainSpeechWords(d: Parameters<typeof rawSpeechWords>[0] & {
  /** the media length: words past it are dropped, times clamped */
  duration?: number;
  /** our server recognises again, fresh (beam search, no stored words): for a result the loop guard rejected */
  recheck?: () => Promise<ServerResult>;
  /** the text when every word was a loop */
  loopError?: string;
}): Promise<SpeechOutcome> {
  const out = await rawSpeechWords(d);
  if (out.kind !== "words") return out;
  // 08.12: EVERY source passes the repetition / hallucination guard (lib/montage/asr-guard.ts) — never 100 captions from a loop
  const g = guardWords(out.words, { duration: d.duration });
  let words = g.words, unrecognised = g.spans;
  if (g.significant && d.recheck) {
    d.onStep?.("server");
    const again = await d.recheck().catch(() => null);
    const second = again && "words" in again && again.words?.length ? guardWords(again.words, { duration: d.duration }) : null;
    if (second && !second.significant) {
      words = g.spans.length ? fillSpans(g.words, g.spans, second.words) : second.words;
      // still unfilled: the stretches where the second recognition heard nothing either
      unrecognised = [...second.spans, ...g.spans.filter((s) => !second.words.some((w) => w.start >= s.start && w.start <= s.end))];
      return words.length ? { kind: "words", words, via: "server", ...(unrecognised.length ? { unrecognised } : {}) } : { kind: "silent" };
    }
  }
  if (!words.length) return { kind: "failed", message: d.loopError ?? "LOOP" };
  return { ...out, words, ...(unrecognised.length ? { unrecognised } : {}) };
}

async function rawSpeechWords(d: {
  /** the video has no sound track at all (decoded in the browser) */
  noAudio?: boolean;
  /** stored server words (null = none); absent when the source is not on the server */
  stored?: () => Promise<ServerResult | null>;
  device: () => Promise<DeviceResult>;
  /** recognise on the server; absent when the source is not on the server */
  server?: () => Promise<ServerResult>;
  /** the person-facing text for a failure of the browser recognition */
  deviceError: (e: unknown) => string;
  /** the person-facing text when the server could not recognise either */
  serverError: (e: unknown) => string;
  onStep?: (step: "stored" | "device" | "server") => void;
}): Promise<SpeechOutcome> {
  if (d.noAudio) return { kind: "silent" };
  if (d.stored) {
    d.onStep?.("stored");
    const have = await d.stored().catch(() => null);
    if (have && "silent" in have) return { kind: "silent" };
    if (have?.words?.length) return { kind: "words", words: have.words, via: "stored" };
  }
  d.onStep?.("device");
  const local = await d.device();
  if ("words" in local) return local.words.length ? { kind: "words", words: local.words, via: "device" } : { kind: "silent" };
  if (local.aborted) return { kind: "stopped" };
  if (!d.server) return { kind: "failed", message: d.deviceError(local.error) };
  d.onStep?.("server");
  try {
    const r = await d.server();
    if ("silent" in r || !r.words?.length) return { kind: "silent" };
    return { kind: "words", words: r.words, via: "server" };
  } catch (e) {
    return { kind: "failed", message: `${d.deviceError(local.error)} ${d.serverError(e)}`.trim() };
  }
}

/**
 * The server step: start the recognition (POST), then ask its state (GET) until the words or the silence are there. A failure the server
 * reports, or no answer within `maxMs`, throws (the caller shows a next step). `signal` stops the waiting.
 */
export async function serverSpeech(d: { start: () => Promise<ServerResult>; state: () => Promise<ServerResult>; signal?: AbortSignal; sleep?: (ms: number) => Promise<void>; everyMs?: number; maxMs?: number; now?: () => number }): Promise<ServerResult> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
  const now = d.now ?? Date.now;
  const until = now() + (d.maxMs ?? 20 * 60_000);
  let r = await d.start();
  for (let misses = 0; ; ) {
    if ("silent" in r || r.words?.length) return r;
    if (r.error) throw new Error(r.error);
    if (!r.running) return { words: null };
    if (d.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (now() > until) throw new Error("SERVER_SPEECH_TIMEOUT");
    await sleep(d.everyMs ?? 3000);
    try { r = await d.state(); misses = 0; } catch (e) { if (d.signal?.aborted || ++misses > 10) throw e; }
  }
}

/** One percent for «Распознаю речь… N%»: model download, its loading, then the recognition itself estimated from the elapsed time. */
export function speechPercent(i: { step?: "stored" | "device" | "server"; phase?: string; progress?: number; elapsedSec: number; durationSec: number }): number {
  const p = Math.min(1, Math.max(0, i.progress ?? 0));
  // the recognition reports no progress of its own: the share of the expected time (≈ the length of the video), never past 95 %
  const byTime = (from: number, span: number, expected: number) => Math.round(from + span * Math.min(0.95, i.elapsedSec / Math.max(5, expected)));
  if (i.step === "stored") return 1;
  if (i.step === "server") return byTime(2, 96, i.durationSec * 1.2 + 20);
  if (i.phase === "download") return Math.round(2 + 50 * p);
  if (i.phase === "model-load") return Math.round(52 + 18 * p);
  // the recognition reports the share of speech windows done (client/asr.ts transcribeBySpeech); the time estimate fills between them
  if (i.phase === "transcribe") return Math.min(99, Math.max(byTime(70, 29, i.durationSec * 0.6 + 5), Math.round(70 + 29 * p)));
  return 1;
}

/** The pool video id behind the editor's source address (`/api/pool/<id>/original`), else the one stored in the document. */
export function serverSourceAsset(sourceUrl: string | null | undefined, docAsset: string | null | undefined): string | null {
  const m = /^\/api\/pool\/([0-9a-f-]{36})\/original$/iu.exec(sourceUrl ?? "");
  if (m) return m[1];
  return docAsset && /^[0-9a-f-]{36}$/iu.test(docAsset) ? docAsset : null;
}

/** `?captions=1` — the project was opened to get captions only (start screen, post page, pool video): no AI, no plaques. */
export const CAPTIONS_ONLY_PARAM = "captions";
export function captionsOnlyHref(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${CAPTIONS_ONLY_PARAM}=1`;
}
