/**
 * Montage speech by quality (owner 08.12, second retest: the browser's greedy Whisper gave 4 garbled cards and lost 11 s of Latvian
 * speech). The editor sends the clip's sound (16 kHz mono WAV, ≤ 60 s — never the video) and the server recognises it with the best
 * engine allowed for the brand, checking every result:
 *   - HomeStory (and Polar unless MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default)): the cloud model with WORD timestamps the server has a key for
 *     (ElevenLabs Scribe, else OpenAI whisper-1) → whisper.cpp large-v3-turbo, beam 5, on our server;
 *   - Polar (cloud off): whisper.cpp large-v3-turbo beam 5 only (the sound stays on our server); its TEXT then gets the quick AI
 *     correction (speech-fix.ts, owner 10.12: main model without thinking, ≤ 20 s, times kept).
 * Each result passes the loop guard and the coverage check against the speech the VAD hears; a hole is filled by the next engine; what
 * no engine heard is returned as «не распознано». Every step is written to a log the editor shows («Подробности распознавания»).
 * Jobs run in this process (a proxy does not keep one request open for minutes); the browser asks for the state.
 */
import { normalizeSpeech } from "./build-rules";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { randomUUID } from "node:crypto";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { cloudAudioAllowedFor } from "@/lib/polar-audio";
import { coverageHole, fillSpans, guardWords, speechCoverage, type GWord, type GuardSpan } from "@/lib/montage/asr-guard";
import { estimateWordTimings, speechRegions } from "@/lib/montage/vad-timings";
import { whisperTimeoutMs } from "./whisper-timeout";
import { interactiveBudgetMs } from "./whisper-plan";
import { getProject } from "./service";
import { z } from "zod";

export type SpeechEngine = "cloud" | "gemini" | "whisper";
export type QualityResult = { words: GWord[]; engine: string; unrecognised: GuardSpan[]; silent: boolean };

/** The order of engines for a brand: the best allowed first. Empty = nothing on this server can recognise (the browser is the last resort). */
export function enginePlan(i: { business: "polar" | "homestory"; cloudAllowed: boolean; cloudProvider: string | null; whisper: boolean; gemini?: boolean;
  /** the recording's length: the one-shot cloud call takes ≤ `maxSpeechSeconds`; Gemini takes any length in pieces (transcribeSegmentsLong) */
  seconds?: number }): SpeechEngine[] {
  const out: SpeechEngine[] = [];
  if (i.cloudAllowed && i.cloudProvider && !((i.seconds ?? 0) > VIDEO_LIMITS.maxSpeechSeconds)) out.push("cloud");
  // 08.12: prod has no ElevenLabs / OpenAI key — Gemini (the gateway's key) hears Latvian far better than whisper; whisper.cpp next
  if (i.cloudAllowed && i.gemini) out.push("gemini");
  if (i.whisper) out.push("whisper");
  return out;
}

/** The whole hole fill (every engine after the first, slot waits included): a person never waits minutes for a few seconds of audio. */
export const holeBudgetMs = (seconds: number) => (seconds <= 180 ? 60_000 : 120_000);

/**
 * Runs the engines in order until the speech is covered: each result is guarded (loops out), its coverage measured against the VAD
 * speech; the next engine only fills the holes (and the loops) of what is already there. `holeRetry`: an engine that may be asked again
 * on just the holes of its own result (Gemini on the cut hole audio — cheap and fast) before the next engine. `holeBudget`: the hole fill
 * stops after this long (its run gets an aborted signal) and the captions go out without the hole — it stays «не распознано».
 * Pure apart from `run`.
 */
export async function recogniseByQuality(d: {
  engines: readonly SpeechEngine[];
  run: (e: SpeechEngine, holes: readonly GuardSpan[] | null, signal?: AbortSignal) => Promise<{ words: GWord[]; name: string }>;
  regions: readonly GuardSpan[]; duration: number; log: (line: string) => void;
  holeRetry?: (e: SpeechEngine) => boolean; holeBudgetMs?: number;
}): Promise<QualityResult> {
  const speechSec = d.regions.reduce((a, r) => a + r.end - r.start, 0);
  let best: { words: GWord[]; holes: GuardSpan[]; names: string[] } | null = null;
  const queue = [...d.engines];
  let holeStart: number | null = null;
  while (queue.length) {
    const e = queue.shift()!;
    let heard: { words: GWord[]; name: string };
    const holes = best ? best.holes : null;
    // a later engine hears only the holes of what is already there (08.12: whisper on all 71 s to fill a 5 s hole took 6 min)
    if (holes) {
      holeStart ??= Date.now();
      const left = d.holeBudgetMs === undefined ? Infinity : d.holeBudgetMs - (Date.now() - holeStart);
      if (left <= 0) { d.log(`hole fill: budget ${Math.round(d.holeBudgetMs! / 1000)} s spent — captions delivered without ${holeText(holes)}`); break; }
      const ac = new AbortController();
      const timer = Number.isFinite(left) ? setTimeout(() => ac.abort(new Error("HOLE_BUDGET")), left) : null;
      try {
        heard = await new Promise<{ words: GWord[]; name: string }>((ok, fail) => {
          ac.signal.addEventListener("abort", () => fail(new Error("HOLE_BUDGET")), { once: true });
          d.run(e, holes, ac.signal).then(ok, fail);
        });
      } catch (err) {
        if (ac.signal.aborted) { d.log(`${e} (holes): stopped — hole fill budget ${Math.round(d.holeBudgetMs! / 1000)} s spent; captions delivered without ${holeText(holes)}`); break; }
        d.log(`${e}: failed — ${(err as Error).message.slice(0, 160)}`); continue;
      } finally { if (timer) clearTimeout(timer); }
    } else {
      try { heard = await d.run(e, null); } catch (err) { d.log(`${e}: failed — ${(err as Error).message.slice(0, 160)}`); continue; }
    }
    const g = guardWords(heard.words, { duration: d.duration });
    const prev = best as { words: GWord[]; holes: GuardSpan[]; names: string[] } | null;
    const words: GWord[] = prev ? fillSpans(prev.words, prev.holes, g.words) : g.words;
    const c = speechCoverage(words, d.regions);
    d.log(`${heard.name}: ${heard.words.length} words, guard dropped ${g.dropped}${g.significant ? " (loop)" : ""}, ratio ${g.compression.toFixed(2)}; coverage ${Math.round(c.share * 100)}% of ${speechSec.toFixed(1)} s speech${c.uncovered.length ? `, holes ${holeText(c.uncovered)}` : ""}`);
    best = { words, holes: [...c.uncovered, ...g.spans], names: [...(prev?.names ?? []), heard.name] };
    if (!coverageHole(c) && !g.significant) break;
    // the first engine's own holes: asked again on just that audio first (if it can), then the next engines
    if (!prev && d.holeRetry?.(e)) queue.unshift(e);
  }
  if (!best) throw new Error("NO_ENGINE");
  const final = speechCoverage(best.words, d.regions);
  const silent = !best.words.length && speechSec < 1;
  d.log(`result: ${best.words.length} words from ${best.names.join(" + ")}; coverage ${Math.round(final.share * 100)}%`);
  return { words: best.words, engine: best.names.join(" + "), unrecognised: final.uncovered, silent };
}

const holeText = (h: readonly GuardSpan[]) => h.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}`).join(", ");

/** Holes → whisper windows: padded 0.4 s, joined when closer than 1 s, clipped to the clip. Pure. */
export function holeWindows(holes: readonly GuardSpan[], duration: number, pad = 0.4): GuardSpan[] {
  const out: GuardSpan[] = [];
  for (const h of [...holes].sort((a, b) => a.start - b.start)) {
    const w = { start: Math.max(0, h.start - pad), end: Math.min(duration, h.end + pad) };
    const cur = out[out.length - 1];
    if (cur && w.start - cur.end < 1) cur.end = Math.max(cur.end, w.end); else out.push(w);
  }
  return out.filter((w) => w.end - w.start >= 0.3);
}

/** One piece of a concatenation: `len` seconds of the clip from `src` sit at `at` in the cut sound. */
export type CutPart = { src: number; at: number; len: number };

/**
 * Several hole windows → ONE sound (one whisper.cpp run / one Gemini request instead of one per window: no repeated model loads), with
 * `gap` seconds of silence between the pieces. Pure.
 */
export function concatWindows(pcm: Float32Array, windows: readonly GuardSpan[], rate = 16_000, gap = 0.5): { pcm: Float32Array; parts: CutPart[]; seconds: number } {
  const parts: CutPart[] = [];
  let at = 0;
  for (const w of windows) {
    const from = Math.max(0, Math.floor(w.start * rate)), to = Math.min(pcm.length, Math.ceil(w.end * rate));
    if (to <= from) continue;
    if (parts.length) at += gap;
    parts.push({ src: from / rate, at, len: (to - from) / rate });
    at += (to - from) / rate;
  }
  const out = new Float32Array(Math.round(at * rate));
  for (const p of parts) out.set(pcm.subarray(Math.round(p.src * rate), Math.round(p.src * rate) + Math.round(p.len * rate)), Math.round(p.at * rate));
  return { pcm: out, parts, seconds: at };
}

/** The piece a cut-sound time belongs to (in a silence gap: the nearest one). */
function partAt(parts: readonly CutPart[], t: number): CutPart | undefined {
  let best = parts[0], dist = Infinity;
  for (const p of parts) {
    const d = t < p.at ? p.at - t : t > p.at + p.len ? t - (p.at + p.len) : 0;
    if (d < dist) { dist = d; best = p; }
    if (d === 0) break;
  }
  return best;
}
const onPart = (p: CutPart, t: number) => +(p.src + Math.min(p.len, Math.max(0, t - p.at))).toFixed(3);

/** A time in the cut sound → the clip's time; a time in a silence gap goes to the nearest piece's edge. Pure. */
export function cutTimeToClip(parts: readonly CutPart[], t: number): number {
  const p = partAt(parts, t);
  return p ? onPart(p, t) : t;
}

/** Words heard in the cut sound → clip times (a word stays on its piece: its end never jumps into the next one). Pure. */
export function cutWordsToClip<W extends GWord>(parts: readonly CutPart[], words: readonly W[]): W[] {
  return words.map((w) => {
    const p = partAt(parts, w.start);
    if (!p) return { ...w };
    const start = onPart(p, w.start);
    return { ...w, start, end: +Math.max(start + 0.05, onPart(p, w.end)).toFixed(3) };
  });
}

/** 16-bit PCM WAV (as the editor sends it) → 16 kHz mono floats. */
export function wavToFloat(wav: Buffer): Float32Array {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new HttpError(400, "INVALID_AUDIO");
  let at = 12, data = -1, size = 0, rate = 0, channels = 1, bits = 16;
  while (at + 8 <= wav.length) {
    const id = wav.toString("ascii", at, at + 4), len = wav.readUInt32LE(at + 4);
    if (id === "fmt ") { channels = wav.readUInt16LE(at + 10); rate = wav.readUInt32LE(at + 12); bits = wav.readUInt16LE(at + 22); }
    if (id === "data") { data = at + 8; size = Math.min(len, wav.length - data); break; }
    at += 8 + len + (len % 2);
  }
  if (data < 0 || rate !== 16_000 || channels !== 1 || bits !== 16) throw new HttpError(400, "INVALID_AUDIO");
  const out = new Float32Array(Math.floor(size / 2));
  for (let i = 0; i < out.length; i++) out[i] = wav.readInt16LE(data + i * 2) / 32768;
  return out;
}

type JobState = {
  done: boolean; log: string[]; result?: QualityResult; error?: string; at: number; userId: string; projectId: string; progress: number; version?: number;
  /** owner 08.12: the pair picked before «Сделать титры» — the speech is recognised in `speech`, the captions end in `captions` */
  speech: SpeechLang; captions: SpeechLang;
  /** what the job is doing now: recognising the speech, putting the text on the sound's times, or translating the captions */
  phase: "recognise" | "align" | "fix" | "translate";
  /** the recognised captions are saved, the translation failed: the editor shows them and offers «Перевести ещё раз» */
  translateError?: string;
  /** the version holds the captions in `captions` (translated, the spoken words kept in `raw`) */
  translated?: boolean;
};
type SpeechLang = "lv" | "ru" | "en";
const Lang = z.enum(["lv", "ru", "en"]);

/**
 * The multipart body of POST /speech: the clip's sound, the language SPOKEN in the video (recognition always runs in it — 08.12: a Russian
 * HomeStory video recognised as Latvian gave «ka varu» ×100) and, optionally, the language of the captions (another one = a translation
 * pass right after the recognition, on the server). Callers without `captionLanguage` get captions in the spoken language, as before.
 */
export function parseSpeechForm(form: FormData): { audio: Blob; language: SpeechLang; captionLanguage?: SpeechLang; fresh: boolean; consent: boolean } {
  const audio = form.get("audio");
  if (!audio || typeof audio === "string") throw new HttpError(400, "INVALID_AUDIO");
  const language = Lang.parse(form.get("language"));
  const cap = form.get("captionLanguage");
  const captionLanguage = cap === null || cap === "" ? undefined : Lang.parse(cap);
  return { audio, language, ...(captionLanguage ? { captionLanguage } : {}), fresh: form.get("fresh") === "1", consent: form.get("consent") === "1" };
}

/** The language to translate the recognised captions into, or null (same language, or none asked). Pure. */
export const translationTarget = (speech: SpeechLang, captions?: SpeechLang | null): SpeechLang | null => (captions && captions !== speech ? captions : null);

/**
 * Word times for text that comes in timed segments (Gemini): each segment's words are laid on the speech the VAD hears inside it, in
 * proportion to their syllables (vad-timings estimateWordTimings — the same code as the browser's CAP-IOS path). Segment times that do not
 * match the sound (most of the speech outside every segment) are not trusted: the whole text is laid over the speech of the clip.
 */
export function wordsFromSegments(pcm: Float32Array, segments: readonly { start: number; end: number; text: string }[], rate = 16_000): GWord[] {
  const segs = segments.filter((x) => x.text.trim() && x.end > x.start);
  if (!segments.some((x) => x.text.trim())) return [];
  const regions = speechRegions(pcm, rate);
  const inSegs = regions.reduce((a, r) => a + segs.reduce((b, x) => b + Math.max(0, Math.min(r.end, x.end + 0.3) - Math.max(r.start, x.start - 0.3)), 0), 0);
  const speech = regions.reduce((a, r) => a + r.end - r.start, 0);
  if (!segs.length || (speech > 1 && inSegs / speech < 0.6)) {
    const text = segments.map((x) => x.text).join(" ");
    const from = regions[0]?.start ?? 0, to = regions[regions.length - 1]?.end ?? pcm.length / rate;
    return estimateWordTimings(pcm, rate, [{ start: from, end: to }], [text]).map((w) => ({ text: w.text, start: w.start, end: w.end }));
  }
  return estimateWordTimings(pcm, rate, segs.map((x) => ({ start: x.start, end: x.end })), segs.map((x) => x.text)).map((w) => ({ text: w.text, start: w.start, end: w.end }));
}

/**
 * Engines whose word times are not acoustic and must be put on the sound before they become captions: Gemini (an LLM's segment times,
 * words spread inside them by loudness). whisper.cpp (DTW) and the cloud word-timestamp models (ElevenLabs, OpenAI) are acoustic.
 */
export const needsAlignment = (e: SpeechEngine): boolean => e === "gemini";

/**
 * A hard limit per engine (08.12: a job sat at «93%» for 6+ minutes). whisper.cpp greedy runs ~1× real time on 2 cores (71 s in about a
 * minute, model load included) and the beam retry of flagged stretches is capped at a fifth of the clip (whisper-local RETRY): a minute
 * for the model and 2.5× the sound is plenty. 12.12: the old 5× gave a 4:19 reel 21.5 min before anyone said anything.
 */
export const engineTimeoutMs = (e: SpeechEngine, seconds: number) => (e === "whisper" ? whisperTimeoutMs(seconds)
  // a long recording goes to Gemini in pieces of ≤ 170 s, two at a time
  : e === "gemini" ? 170_000 * Math.max(1, Math.ceil(seconds / 340)) : 170_000);

/** The project's words from a finished server job, written into a new version by the server itself (the tab may be closed). */
export async function applyWordsToProject(s: Session, projectId: string, words: readonly GWord[], language: "lv" | "ru" | "en", opts: { fresh?: boolean; markCaption?: boolean } = {}): Promise<number> {
  const { getVersion, saveVersion } = await import("./service");
  const { toProject } = await import("./doc");
  const { withWords } = await import("./engine");
  const { retimeWords } = await import("./retime");
  for (let attempt = 0; ; attempt++) {
    const project = await getProject(s, projectId);
    const { doc } = await getVersion(s, projectId, project.currentVersion);
    const heard = words.map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: Math.max(w.end, w.start + 0.05) }));
    // the text the project already has (hand-edited, a pasted script) keeps; only its times come from this recognition (alignScript).
    // «Повторить» (fresh): the new recognition as it is — never the old (maybe wrong-language) words
    const kept = opts.fresh ? heard : retimeWords(heard, doc.words, language).words;
    // «Сделать титры» with a pair / «Повторить»: the words on screen are the speech now, the caption mark follows it (a translation, if
    // asked, sets its own). A plain re-time keeps the mark (never forces the speech language over translated captions).
    const next = { ...doc, ...withWords(toProject(doc), kept, language), ...(opts.markCaption ? { captionLanguage: language } : {}) } as typeof doc;
    try { return (await saveVersion(s, projectId, { doc: next, baseVersion: project.currentVersion, source: "transcript", note: "Титры: речь распознана на сервере" })).version; }
    catch (e) { if ((e as { status?: number }).status === 409 && attempt < 2) continue; throw e; }
  }
}
const jobs = new Map<string, JobState>();
export const MAX_SPEECH_SEC = VIDEO_LIMITS.maxServerSpeechSeconds;

/** Starts the recognition of a clip's sound for this project; returns the job id. */
export async function startSpeechJob(s: Session, projectId: string, wav: Buffer, language: "lv" | "ru" | "en", opts: { captionLanguage?: SpeechLang; fresh?: boolean; consent?: boolean } = {}): Promise<{ job: string; engines: SpeechEngine[] }> {
  const project = await getProject(s, projectId);
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  // one recognition per project (review 08.12): a second press, another tab or a page that stopped waiting follows the running job —
  // never two writers of the same captions
  const running = activeSpeechJob(s, projectId);
  if (running) return { job: running, engines: [] };
  // a quiet voice (−30…−45 dB) is brought to a normal level before the VAD and whisper (owner 10.12: a quiet Polar voice gave no captions)
  const norm = normalizeSpeech(wavToFloat(wav));
  const pcm = norm.pcm;
  const duration = pcm.length / 16_000;
  if (duration < 0.3 || duration > MAX_SPEECH_SEC) throw new HttpError(413, "AUDIO_TOO_LONG");
  const { timedSttProvider, transcribeTimedWords } = await import("@/lib/stt");
  const { montageCloudAsrEnabled, transcribeSegments, transcribeSegmentsLong } = await import("./montage-asr");
  const { whisperAvailable, whisperWordsRaw, withWhisperSlot, encodeWav16 } = await import("./whisper-local");
  const { alignTextToSound } = await import("./acoustic-align");
  const provider = await timedSttProvider();
  const engines = enginePlan({ business: project.business, cloudAllowed: cloudAudioAllowedFor(project.business), cloudProvider: provider, whisper: await whisperAvailable(), gemini: montageCloudAsrEnabled(), seconds: duration });
  if (!engines.length) throw new HttpError(503, "Распознавание речи на сервере сейчас недоступно.");
  const id = randomUUID();
  const target = translationTarget(language, opts.captionLanguage);
  const st: JobState = { done: false, log: [], at: Date.now(), userId: s.userId, projectId, progress: 0, speech: language, captions: target ?? language, phase: "recognise" };
  // with a translation after it, the recognition fills the first 85 % of the one progress
  const span = target ? 0.85 : 1;
  jobs.set(id, st);
  const vad: { evenLoud?: boolean } = {};
  const regions = speechRegions(pcm, 16_000, 0, pcm.length / 16_000, { info: vad });
  const log = (line: string) => { st.log.push(line); };
  if (norm.gainDb) log(`quiet sound (loud frames ${norm.level.p95Db} dB): gain +${norm.gainDb} dB before VAD and whisper`);
  log(`server: ${project.business}, speech ${language}${target ? ` → captions ${target}` : ""}, ${duration.toFixed(1)} s; VAD speech ${regions.map((r) => `${r.start.toFixed(1)}–${r.end.toFixed(1)}`).join(", ") || "none"}; engines ${engines.map((e) => (e === "cloud" ? provider : e === "gemini" ? "gemini (segments)" : "whisper.cpp greedy, beam 5 on flagged spans")).join(" → ")}`);
  // how long a request waited for the one whisper.cpp slot (10.12: 4+ minutes behind the background pool queue went unseen)
  const slotWait = (ms: number) => { if (ms >= 500) log(`slot wait ${(ms / 1000).toFixed(1)} s`); };
  void recogniseByQuality({
    engines, regions, duration, log,
    // Gemini's own holes: asked again on just the hole audio first; the whole hole fill is capped (then «не распознано», never minutes)
    holeRetry: (e) => e === "gemini", holeBudgetMs: holeBudgetMs(duration),
    run: async (e, holes, outerSignal) => {
      // the engine's limit KILLS its run (12.12: a timed-out whisper.cpp kept the one slot while the job had already said «timeout»)
      const stopper = new AbortController();
      outerSignal?.addEventListener("abort", () => stopper.abort(outerSignal.reason), { once: true });
      const signal = stopper.signal;
      const k = engines.indexOf(e), share = 1 / engines.length;
      const at = (p: number) => { st.progress = Math.max(st.progress, Math.min(0.99, (k + p) * share) * span); };
      // engines that report no progress: their share fills by time towards 95 %
      const t0 = Date.now(), tick = e === "whisper" ? null : setInterval(() => at(Math.min(0.95, (Date.now() - t0) / (duration * 400 + 15_000))), 1000);
      try {
        const heard = await withTimeout(engineTimeoutMs(e, duration), stopper, (async () => {
          if (e === "cloud") {
            const r = await transcribeTimedWords(wav, language, { business: project.business, userId: s.userId, seconds: duration });
            if (!r) throw new Error("cloud not allowed");
            return { words: r.words, name: r.provider };
          }
          if (e === "gemini" && holes) {
            // 10.12: Gemini misses the first seconds of some clips; asked again on just that audio (cut, padded, language forced) it is
            // fast and cheap. Its words are put on the sound like the main path, on the cut sound, then mapped back to the clip.
            const cut = concatWindows(pcm, holeWindows(holes, duration, 0.6));
            if (!cut.parts.length) return { words: [], name: "gemini (holes)" };
            log(`gemini on holes only: ${holeText(cut.parts.map((p) => ({ start: p.src, end: p.src + p.len })))} (${cut.seconds.toFixed(1)} s, one request)`);
            const segs = await transcribeSegments({ business: project.business, projectId, userId: s.userId, wav: Buffer.from(encodeWav16(cut.pcm)), seconds: cut.seconds, language });
            log(`gemini (holes): ${segs.length} segments`);
            const est = wordsFromSegments(cut.pcm, segs);
            if (!est.length) return { words: [], name: "gemini (holes)" };
            if (tick) clearInterval(tick);
            st.phase = "align";
            try {
              const a = await alignTextToSound({ pcm: cut.pcm, words: est, language, regions: speechRegions(cut.pcm, 16_000), duration: cut.seconds, log, signal, onSlotWait: slotWait });
              return { words: cutWordsToClip(cut.parts, a.words), name: a.aligned ? `gemini text + ${a.model} times (holes)` : "gemini (holes, estimated times)" };
            } finally { st.phase = "recognise"; }
          }
          if (e === "gemini") {
            // a long video (> 170 s, an already-edited reel) goes in pieces; a short one is one request as before
            const segs = duration > 170 ? await transcribeSegmentsLong({ business: project.business, projectId, userId: s.userId, pcm, language })
              : await transcribeSegments({ business: project.business, projectId, userId: s.userId, wav, seconds: duration, language });
            log(`gemini: ${segs.length} segments`);
            return { words: wordsFromSegments(pcm, segs), name: "gemini (segments → VAD word times)" };
          }
          if (holes) {
            // only the holes (padded, merged), all of them in ONE whisper.cpp run (silence between them, times mapped back): the model
            // loads once, seconds of audio instead of the whole clip
            const cut = concatWindows(pcm, holeWindows(holes, duration));
            if (!cut.parts.length) return { words: [], name: "whisper.cpp large-v3-turbo (holes)" };
            log(`whisper on holes only: ${holeText(cut.parts.map((p) => ({ start: p.src, end: p.src + p.len })))} (${cut.seconds.toFixed(1)} s, one run)`);
            const r = await withWhisperSlot("montage", (sig) => whisperWordsRaw(cut.pcm, 16_000, language, { timeoutMs: engineTimeoutMs(e, cut.seconds), signal: sig, onProgress: at }), { signal, onWait: slotWait });
            return { words: cutWordsToClip(cut.parts, r.words), name: "whisper.cpp large-v3-turbo (holes)" };
          }
          const r = await withWhisperSlot("montage", (sig) => whisperWordsRaw(pcm, 16_000, language, { onProgress: at, timeoutMs: engineTimeoutMs(e, duration), signal: sig, budgetMs: interactiveBudgetMs(duration), log }), { signal, onWait: slotWait });
          return { words: r.words, name: "whisper.cpp large-v3-turbo greedy" };
        })());
        if (!needsAlignment(e) || holes || !heard.words.length) return heard;
        // Gemini's text is right, its times are an LLM's guesses: the times come from the sound (a small whisper.cpp with DTW, here)
        if (tick) clearInterval(tick);
        st.phase = "align";
        try {
          const a = await alignTextToSound({ pcm, words: heard.words, language, regions, duration, log, evenLoud: vad.evenLoud, onProgress: (p) => at(0.9 + 0.09 * p), onSlotWait: slotWait });
          return a.aligned ? { words: a.words, name: `gemini text + ${a.model} times` } : heard;
        } finally { st.phase = "recognise"; }
      } finally { if (tick) clearInterval(tick); at(1); }
    },
  }).then(async (heardResult) => {
    // Polar (owner 10.12): whisper.cpp's text gets the same AI correction as the montage build — text only (the sound stays here), word
    // times kept (alignWords), quick: main model without thinking, one call per clip, ≤ 20 s (then whisper's words stay), nothing under 3 words
    const polarFix = project.business === "polar" && !heardResult.silent && heardResult.words.length > 0;
    if (polarFix) { st.phase = "fix"; st.progress = Math.max(st.progress, 0.9 * span); }
    const r = polarFix ? { ...heardResult, words: await fixPolarWords(heardResult.words, { business: project.business, userId: s.userId, projectId, language, log }) } : heardResult;
    if (polarFix) st.phase = "recognise";
    st.result = r;
    // the server writes the captions into the project itself: the owner can close the tab and find them ready
    if (!r.silent && r.words.length) {
      try { st.version = await applyWordsToProject(s, projectId, r.words, language, { fresh: opts.fresh, markCaption: Boolean(opts.fresh) || opts.captionLanguage !== undefined }); log(`saved as version ${st.version}`); }
      catch (e) { log(`save: failed — ${(e as Error).message.slice(0, 160)}`); }
      // the captions in another language than the speech: translated here, on the server (the tab may be closed), into a new version;
      // the spoken words stay in `raw`. Polar: the same consent rule as the «Титры на языке» buttons (translate-captions.ts).
      if (target && st.version) {
        st.phase = "translate"; st.progress = Math.max(st.progress, 0.86);
        try {
          const { translateCaptions } = await import("./translate-captions");
          const tr = await translateCaptions(projectId, target, s.userId, { consent: opts.consent, force: true });
          st.version = tr.version; st.translated = true; st.progress = 0.99;
          log(`translated ${tr.cards} cards ${language} → ${target}, version ${tr.version}`);
        } catch (e) {
          st.translateError = (e as Error).message || "Не удалось перевести титры.";
          log(`translate: failed — ${st.translateError.slice(0, 160)}`);
        }
      }
    }
  }, (e) => {
    const m = (e as Error).message;
    const timedOut = m === "ENGINE_TIMEOUT" || st.log.some((l) => l.includes("ENGINE_TIMEOUT"));
    st.error = timedOut ? `Сервер не успел распознать речь за ${Math.round(engineTimeoutMs("whisper", duration) / 60_000)} мин. Нажмите «Повторить» или вставьте текст ролика.` : m === "NO_ENGINE" ? "Ни один распознаватель на сервере не ответил." : m === "ENGINE_TIMEOUT" ? `Сервер не успел распознать речь за ${Math.round(engineTimeoutMs("whisper", duration) / 60_000)} мин. Нажмите «Повторить» или вставьте текст ролика.` : "Сервер не смог распознать речь.";
    log(`error: ${m}`);
  })
    .finally(() => { st.done = true; for (const [k, v] of jobs) if (v.done && Date.now() - v.at > 3_600_000) jobs.delete(k); });
  return { job: id, engines };
}

export function speechJobState(s: Session, projectId: string, job: string) {
  const st = jobs.get(job);
  if (!st || st.userId !== s.userId || st.projectId !== projectId) throw new HttpError(404, "Распознавание не найдено (сервер перезапускался?). Нажмите «Повторить».");
  const langs = { speechLanguage: st.speech, captionLanguage: st.captions };
  if (!st.done) return { running: true as const, progress: +st.progress.toFixed(2), phase: st.phase, ...langs, log: st.log };
  if (st.error) return { error: st.error, ...langs, log: st.log };
  const r = st.result!;
  return r.silent ? { silent: true as const, log: st.log } : {
    words: r.words, engine: r.engine, unrecognised: r.unrecognised, log: st.log, ...langs, ...(st.version ? { version: st.version } : {}),
    ...(st.translated ? { translated: true as const } : {}), ...(st.translateError ? { translateError: st.translateError } : {}),
  };
}

/** The recognition of this project still running on the server (the editor opened later picks it up), or null. */
export function activeSpeechJob(s: Session, projectId: string): string | null {
  for (const [id, st] of jobs) if (st.projectId === projectId && st.userId === s.userId && !st.done) return id;
  return null;
}

/** The text correction of the heard words (speech-fix.ts, quick mode): GWord in, GWord out — same times, the corrected text. */
export async function fixPolarWords(words: readonly GWord[], o: { business: "polar" | "homestory"; userId: string | null; projectId: string; language: SpeechLang; log: (line: string) => void }): Promise<GWord[]> {
  const { fixSpeechText, fixLogLine } = await import("./speech-fix");
  const heard = words.map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: w.end }));
  try {
    const r = await fixSpeechText(heard, { business: o.business, userId: o.userId, entity: { type: "video_project", id: o.projectId }, speechLanguage: o.language, fast: true, log: o.log });
    if (r.outcome === "skipped") { o.log(`text fix: skipped (${words.length} words)`); return [...words]; }
    o.log(fixLogLine(r));
    return r.words.map((w) => ({ text: w.text, start: w.start, end: w.end }));
  } catch (e) {
    o.log(`text fix: failed — ${((e as Error)?.message ?? String(e)).slice(0, 160)}; heard words kept`);
    return [...words];
  }
}

/** Rejects with ENGINE_TIMEOUT after `ms` and aborts `stop` (the run's whisper.cpp is killed, the slot freed). */
function withTimeout<T>(ms: number, stop: AbortController, p: Promise<T>): Promise<T> {
  return new Promise<T>((ok, fail) => {
    const t = setTimeout(() => { stop.abort(new Error("ENGINE_TIMEOUT")); fail(new Error("ENGINE_TIMEOUT")); }, ms);
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); fail((e as Error).message === "WHISPER_TIMEOUT" ? new Error("ENGINE_TIMEOUT") : e); });
  });
}
