/**
 * Montage speech by quality (owner 08.12, second retest: the browser's greedy Whisper gave 4 garbled cards and lost 11 s of Latvian
 * speech). The editor sends the clip's sound (16 kHz mono WAV, ≤ 60 s — never the video) and the server recognises it with the best
 * engine allowed for the brand, checking every result:
 *   - HomeStory (and Polar only with MONTAGE_CLOUD_ASR_POLAR=1): the cloud model with WORD timestamps the server has a key for
 *     (ElevenLabs Scribe, else OpenAI whisper-1) → whisper.cpp large-v3-turbo, beam 5, on our server;
 *   - Polar (cloud off): whisper.cpp large-v3-turbo beam 5 only (the sound stays on our server).
 * Each result passes the loop guard and the coverage check against the speech the VAD hears; a hole is filled by the next engine; what
 * no engine heard is returned as «не распознано». Every step is written to a log the editor shows («Подробности распознавания»).
 * Jobs run in this process (a proxy does not keep one request open for minutes); the browser asks for the state.
 */
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { randomUUID } from "node:crypto";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { cloudAudioAllowedFor } from "@/lib/polar-audio";
import { coverageHole, fillSpans, guardWords, speechCoverage, type GWord, type GuardSpan } from "@/lib/montage/asr-guard";
import { speechRegions } from "@/lib/montage/vad-timings";
import { getProject } from "./service";

export type SpeechEngine = "cloud" | "whisper";
export type QualityResult = { words: GWord[]; engine: string; unrecognised: GuardSpan[]; silent: boolean };

/** The order of engines for a brand: the best allowed first. Empty = nothing on this server can recognise (the browser is the last resort). */
export function enginePlan(i: { business: "polar" | "homestory"; cloudAllowed: boolean; cloudProvider: string | null; whisper: boolean }): SpeechEngine[] {
  const out: SpeechEngine[] = [];
  if (i.cloudAllowed && i.cloudProvider) out.push("cloud");
  if (i.whisper) out.push("whisper");
  return out;
}

/**
 * Runs the engines in order until the speech is covered: each result is guarded (loops out), its coverage measured against the VAD
 * speech; the next engine only fills the holes (and the loops) of what is already there. Pure apart from `run`.
 */
export async function recogniseByQuality(d: { engines: readonly SpeechEngine[]; run: (e: SpeechEngine) => Promise<{ words: GWord[]; name: string }>; regions: readonly GuardSpan[]; duration: number; log: (line: string) => void }): Promise<QualityResult> {
  const speechSec = d.regions.reduce((a, r) => a + r.end - r.start, 0);
  let best: { words: GWord[]; holes: GuardSpan[]; names: string[] } | null = null;
  for (const e of d.engines) {
    let heard: { words: GWord[]; name: string };
    try { heard = await d.run(e); } catch (err) { d.log(`${e}: failed — ${(err as Error).message.slice(0, 160)}`); continue; }
    const g = guardWords(heard.words, { duration: d.duration });
    const prev = best as { words: GWord[]; holes: GuardSpan[]; names: string[] } | null;
    const words: GWord[] = prev ? fillSpans(prev.words, prev.holes, g.words) : g.words;
    const c = speechCoverage(words, d.regions);
    d.log(`${heard.name}: ${heard.words.length} words, guard dropped ${g.dropped}${g.significant ? " (loop)" : ""}, ratio ${g.compression.toFixed(2)}; coverage ${Math.round(c.share * 100)}% of ${speechSec.toFixed(1)} s speech${c.uncovered.length ? `, holes ${c.uncovered.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}`).join(", ")}` : ""}`);
    best = { words, holes: [...c.uncovered, ...g.spans], names: [...(prev?.names ?? []), heard.name] };
    if (!coverageHole(c) && !g.significant) break;
  }
  if (!best) throw new Error("NO_ENGINE");
  const final = speechCoverage(best.words, d.regions);
  const silent = !best.words.length && speechSec < 1;
  d.log(`result: ${best.words.length} words from ${best.names.join(" + ")}; coverage ${Math.round(final.share * 100)}%`);
  return { words: best.words, engine: best.names.join(" + "), unrecognised: final.uncovered, silent };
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

type JobState = { done: boolean; log: string[]; result?: QualityResult; error?: string; at: number; userId: string; projectId: string };
const jobs = new Map<string, JobState>();
export const MAX_SPEECH_SEC = VIDEO_LIMITS.maxSpeechSeconds;

/** Starts the recognition of a clip's sound for this project; returns the job id. */
export async function startSpeechJob(s: Session, projectId: string, wav: Buffer, language: "lv" | "ru" | "en"): Promise<{ job: string; engines: SpeechEngine[] }> {
  const project = await getProject(s, projectId);
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const pcm = wavToFloat(wav);
  const duration = pcm.length / 16_000;
  if (duration < 0.3 || duration > MAX_SPEECH_SEC) throw new HttpError(413, "AUDIO_TOO_LONG");
  const { timedSttProvider, transcribeTimedWords } = await import("@/lib/stt");
  const { whisperAvailable, whisperWordsRaw, withWhisperSlot } = await import("./whisper-local");
  const provider = timedSttProvider();
  const engines = enginePlan({ business: project.business, cloudAllowed: cloudAudioAllowedFor(project.business), cloudProvider: provider, whisper: await whisperAvailable() });
  if (!engines.length) throw new HttpError(503, "Распознавание речи на сервере сейчас недоступно.");
  const id = randomUUID();
  const st: JobState = { done: false, log: [], at: Date.now(), userId: s.userId, projectId };
  jobs.set(id, st);
  const regions = speechRegions(pcm, 16_000);
  const log = (line: string) => { st.log.push(line); };
  log(`server: ${project.business}, ${language}, ${duration.toFixed(1)} s; VAD speech ${regions.map((r) => `${r.start.toFixed(1)}–${r.end.toFixed(1)}`).join(", ") || "none"}; engines ${engines.map((e) => (e === "cloud" ? provider : "whisper.cpp beam 5")).join(" → ")}`);
  void recogniseByQuality({
    engines, regions, duration, log,
    run: async (e) => {
      if (e === "cloud") {
        const r = await transcribeTimedWords(wav, language, { business: project.business, userId: s.userId, seconds: duration });
        if (!r) throw new Error("cloud not allowed");
        return { words: r.words, name: r.provider };
      }
      const r = await withWhisperSlot("montage", () => whisperWordsRaw(pcm, 16_000, language, { beam: true }));
      return { words: r.words, name: "whisper.cpp large-v3-turbo beam 5" };
    },
  }).then((r) => { st.result = r; }, (e) => { st.error = (e as Error).message === "NO_ENGINE" ? "Ни один распознаватель на сервере не ответил." : "Сервер не смог распознать речь."; log(`error: ${(e as Error).message}`); })
    .finally(() => { st.done = true; for (const [k, v] of jobs) if (v.done && Date.now() - v.at > 3_600_000) jobs.delete(k); });
  return { job: id, engines };
}

export function speechJobState(s: Session, projectId: string, job: string) {
  const st = jobs.get(job);
  if (!st || st.userId !== s.userId || st.projectId !== projectId) throw new HttpError(404, "Распознавание не найдено (сервер перезапускался?). Нажмите «Повторить».");
  if (!st.done) return { running: true as const, log: st.log };
  if (st.error) return { error: st.error, log: st.log };
  const r = st.result!;
  return r.silent ? { silent: true as const, log: st.log } : { words: r.words, engine: r.engine, unrecognised: r.unrecognised, log: st.log };
}
