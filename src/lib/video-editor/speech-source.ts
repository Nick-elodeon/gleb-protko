/**
 * Where the words of a montage come from — by QUALITY (owner 08.12, second retest: the browser's greedy Whisper gave 4 garbled cards
 * and lost 11 s of Latvian speech). One order for every entry point («Только титры», «Сделать титры», the automatic montage):
 *   1. Polar only: the words our server already recognised for this pool video (whisper.cpp; stored) — if they pass the checks;
 *   2. our server, given the clip's sound: the best engine the brand allows (HomeStory: a cloud model with word timestamps → whisper.cpp
 *      large-v3-turbo beam 5; Polar: whisper.cpp beam 5), each result guarded and checked for coverage there (lib/video-editor/speech-engines.ts);
 *   3. this browser (WebGPU Whisper) — only when the server cannot be reached / has no engine; its holes are reported.
 * Every source passes the loop guard and the coverage check against the speech the VAD hears here; what no engine heard is returned as
 * «не распознано» (never silently missing). Every step goes to `log` («Подробности распознавания»). Pure: the steps are injected.
 */
import { coverageHole, fillSpans, guardWords, speechCoverage, type GuardSpan } from "@/lib/montage/asr-guard";

export type HeardWord = { text: string; start: number; end: number };
export type SpeechOutcome =
  /** `unrecognised`: speech stretches without words after every engine («не распознано») */
  | { kind: "words"; words: HeardWord[]; via: "stored" | "device" | "server"; unrecognised?: GuardSpan[]; engine?: string }
  /** the recording has no speech (or no sound at all): say so plainly, never a montage error */
  | { kind: "silent" }
  /** nothing could recognise it: `message` says what to do next */
  | { kind: "failed"; message: string }
  | { kind: "stopped" }
  /** the server job is still running (this page stopped waiting): follow it later — never a second writer (browser + translation) */
  | { kind: "running" };

export type DeviceResult = { words: HeardWord[] } | { error: unknown; aborted?: boolean };
export type ServerResult = {
  words: HeardWord[] | null; running?: boolean; error?: string; engine?: string; unrecognised?: GuardSpan[]; log?: string[]; progress?: number; version?: number;
  /** the server job's step and its pair of languages (recognition in `speechLanguage`, captions in `captionLanguage`) */
  phase?: "recognise" | "align" | "fix" | "translate"; speechLanguage?: "lv" | "ru" | "en"; captionLanguage?: "lv" | "ru" | "en";
  /** the version holds translated captions / the translation after the recognition failed (the recognised captions are saved) */
  translated?: true; translateError?: string;
} | { silent: true; log?: string[] };

type Step = "stored" | "device" | "server";
export async function obtainSpeechWords(d: {
  /** the video has no sound track at all (decoded in the browser) */
  noAudio?: boolean;
  /** the media length: words past it are dropped, times clamped */
  duration?: number;
  /** the speech the VAD hears in this clip (strict): the coverage check; absent = not measured */
  regions?: readonly GuardSpan[];
  /** stored server words (Polar: whisper.cpp, made in the background); absent when not wanted or not on the server */
  stored?: () => Promise<ServerResult | null>;
  /** recognition by quality on our server (the clip's sound); throws when the server cannot */
  server?: () => Promise<ServerResult>;
  /** this browser's Whisper; absent = never in the browser (serverWordsOnly: a project whose words come from our server) */
  device?: () => Promise<DeviceResult>;
  deviceError: (e: unknown) => string;
  serverError: (e: unknown) => string;
  /** the text when every word was a loop */
  loopError?: string;
  onStep?: (step: Step) => void;
  log?: (line: string) => void;
}): Promise<SpeechOutcome> {
  const log = d.log ?? (() => undefined);
  if (d.noAudio) { log("no sound track"); return { kind: "silent" }; }
  const speechSec = (d.regions ?? []).reduce((a, r) => a + r.end - r.start, 0);
  if (d.regions) log(`VAD speech here: ${d.regions.map((r) => `${r.start.toFixed(1)}–${r.end.toFixed(1)}`).join(", ") || "none"} (${speechSec.toFixed(1)} s)`);
  /** guard + coverage of one result; `prev` = words already accepted (the new ones only fill its holes) */
  const check = (name: string, words: HeardWord[], prev?: { words: HeardWord[]; holes: GuardSpan[] }) => {
    const g = guardWords(words, { duration: d.duration });
    const merged = prev ? fillSpans(prev.words, prev.holes, g.words) : g.words;
    const c = d.regions ? speechCoverage(merged, d.regions) : null;
    const holes = [...(c?.uncovered ?? []), ...g.spans];
    log(`${name}: ${words.length} words, guard dropped ${g.dropped}${g.significant ? " (loop)" : ""}${c ? `, coverage ${Math.round(c.share * 100)}%${c.uncovered.length ? ` holes ${c.uncovered.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}`).join(", ")}` : ""}` : ""}`);
    return { words: merged, holes, good: !g.significant && !(c && coverageHole(c)), uncovered: c?.uncovered ?? g.spans };
  };
  const done = (via: Step, r: { words: HeardWord[]; uncovered: GuardSpan[] }, engine?: string): SpeechOutcome => {
    if (!r.words.length) return speechSec >= 1 ? { kind: "failed", message: d.loopError ?? "LOOP" } : { kind: "silent" };
    log(`using ${via}${engine ? ` (${engine})` : ""}: ${r.words.length} words${r.uncovered.length ? `, not recognised ${r.uncovered.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}`).join(", ")}` : ""}`);
    return { kind: "words", words: r.words, via, ...(engine ? { engine } : {}), ...(r.uncovered.length ? { unrecognised: r.uncovered } : {}) };
  };

  // 1. stored server words (Polar), only when they pass the guard AND cover the speech
  if (d.stored) {
    d.onStep?.("stored");
    const have = await d.stored().catch(() => null);
    if (have && "silent" in have) { log("stored: silent"); return { kind: "silent" }; }
    if (have?.words?.length) {
      const r = check("stored whisper.cpp", have.words);
      if (r.good) return done("stored", r);
    } else log("stored: none");
  }
  // 2. our server by quality
  let best: ReturnType<typeof check> | null = null;
  let serverFailure: unknown = null;
  if (d.server) {
    d.onStep?.("server");
    try {
      const r = await d.server();
      for (const line of r.log ?? []) log(line);
      if ("silent" in r) return { kind: "silent" };
      if (r.words?.length) {
        best = check(`server ${r.engine ?? ""}`.trim(), r.words);
        best.uncovered = [...best.uncovered, ...(r.unrecognised ?? [])].filter((s, i, a) => a.findIndex((x) => Math.abs(x.start - s.start) < 0.3) === i);
        if (best.good || !speechSec) return done("server", best, r.engine);
      } else if (speechSec < 1) return { kind: "silent" };
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") return { kind: "stopped" };
      if ((e as Error)?.message === "SERVER_SPEECH_TIMEOUT") { log("server: still running — not waiting longer here"); return { kind: "running" }; }
      serverFailure = e;
      log(`server: unavailable — ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    }
  }
  // server only (lead 09.12: the browser's Whisper hung at 93 % in a background tab): the server's words as they are (holes are said),
  // or its failure in words — never a recognition in this browser
  if (!d.device) {
    if (best) return done("server", best);
    return { kind: "failed", message: serverFailure ? d.serverError(serverFailure) : d.serverError(new Error("no words")) };
  }
  // 3. this browser: when the server could not, or to fill what the server left empty
  d.onStep?.("device");
  const local = await d.device();
  if (!("words" in local)) {
    if (local.aborted) return { kind: "stopped" };
    log(`device: failed — ${String((local.error as Error)?.message ?? local.error).slice(0, 160)}`);
    if (best) return done("server", best);
    return { kind: "failed", message: `${d.deviceError(local.error)}${serverFailure ? ` ${d.serverError(serverFailure)}` : ""}`.trim() };
  }
  if (!local.words.length && !best) { log("device: no words"); return speechSec >= 1 ? { kind: "failed", message: d.loopError ?? "LOOP" } : { kind: "silent" }; }
  const r = check("device Whisper", local.words, best ? { words: best.words, holes: best.holes } : undefined);
  return done(best ? "server" : "device", r);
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
  // the server reports its own progress (whisper.cpp -pp, engines by time); without it, the time estimate
  if (i.step === "server") return i.progress ? Math.min(99, Math.max(2, Math.round(2 + 97 * p))) : byTime(2, 96, i.durationSec * 1.2 + 20);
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

/**
 * The words of this project come from OUR SERVER only (lead 09.12, Polar main + 5 b-roll): the automatic paths of the editor never start
 * the browser's recognition for a project the server build made (`doc.autoMontage` still there, or the speech language confirmed with a
 * server source video), nor while a server speech job of the project runs — they reload the latest version and wait for the server's
 * words. The browser path stays for projects where no server words can come (a file only on this device, no job). Pure.
 */
export function serverWordsOnly(doc: { autoMontage?: unknown; speechLanguageConfirmed?: boolean }, o: { serverAsset: string | null; serverJob?: boolean }): boolean {
  return Boolean(doc.autoMontage) || (doc.speechLanguageConfirmed === true && Boolean(o.serverAsset)) || Boolean(o.serverJob);
}

/**
 * «Reload the latest version» (serverWordsOnly): the words the server saved into the project after this page loaded. `current` = the
 * project's current version on the server, `loaded` = the version this page holds; returns the version to adopt, or null when nothing newer.
 */
export function newerServerVersion(current: number | null | undefined, loaded: number): number | null {
  return typeof current === "number" && current > loaded ? current : null;
}

/** `?captions=1` — the project was opened to get captions only (start screen, post page, pool video): no AI, no plaques. */
export const CAPTIONS_ONLY_PARAM = "captions";
/**
 * `pair`: the two languages picked on the start screen (`&speechLang=…&capLang=…`) — only such a link starts the recognition by itself;
 * without it the editor opens «Титры» with the switches and «Сделать титры» (the language is never guessed).
 */
export function captionsOnlyHref(url: string, pair?: { speech: "lv" | "ru" | "en"; captions: "lv" | "ru" | "en" }): string {
  return `${url}${url.includes("?") ? "&" : "?"}${CAPTIONS_ONLY_PARAM}=1${pair ? `&speechLang=${pair.speech}&capLang=${pair.captions}` : ""}`;
}

/**
 * A video dropped on the editor of a project that already has its file: it is kept in this browser (IndexedDB) under this key and the
 * start screen opens with `?dropped=1`, reads it and offers «Сделать титры» at once (nothing goes to the server before a button).
 */
export const DROPPED_FILE_KEY = "drop:pending";
export const DROPPED_PARAM = "dropped";
