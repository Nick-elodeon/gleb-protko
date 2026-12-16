/**
 * «Новый ролик» → «Смонтировать» (lead 09.12, P0): the speech of the MAIN video is recognised on OUR SERVER, inside the build job — never in
 * the browser by default (the owner's run: 6 Polar videos took 8 min in the browser, then hung 15+ min on «читаю звук» while the laptop
 * was locked; a background tab is throttled). Order, for the main video only (b-roll needs no speech):
 *   1. words the background queue already stored for this pool video (asset_speech, same language) — nothing runs;
 *   2. the editor's engines by quality (speech-engines.ts, the same plan and the same brand rule):
 *      HomeStory — the cloud model with word times / Gemini text + acoustic alignment (≤ 182 s of sound), then whisper.cpp;
 *      Polar — whisper.cpp on our server only (cloudAudioAllowedFor: the owner's flag, unchanged — no new cloud path).
 * The result is fitted to the sound and stored for the next montage. Pure apart from the injected engines (tests drive `deps`).
 */
import type { Business } from "@/lib/db/schema";
import type { Word } from "@/lib/montage/types";
import type { GWord } from "@/lib/montage/asr-guard";
import { speechRegions } from "@/lib/montage/vad-timings";
import { cloudAudioAllowedFor } from "@/lib/polar-audio";
import { encodeWav } from "./audio";
import { enginePlan, engineTimeoutMs, holeWindows, needsAlignment, recogniseByQuality, wordsFromSegments, type SpeechEngine } from "./speech-engines";
import { fitWordsToSound } from "./clean-speech";
import { interactiveBudgetMs } from "./whisper-plan";
import { cachedSpeech, rememberSpeech } from "./speech-cache";

const RATE = 16_000;
type Lang = "lv" | "ru" | "en";

export type MainSpeechDeps = {
  stored: (assetId: string, language: Lang | null) => Promise<GWord[] | null>;
  save: (assetId: string, language: Lang, words: GWord[]) => Promise<void>;
  /** owner 13.12: stored CLOUD words of this asset + language (asset_speech_cloud) — preferred over whisper's; absent = none kept */
  storedCloud?: (assetId: string, language: Lang) => Promise<{ words: GWord[]; engine: string } | null>;
  saveCloud?: (assetId: string, language: Lang, engine: string, words: GWord[]) => Promise<void>;
  whisper: () => Promise<boolean>;
  cloudProvider: () => Promise<string | null>;
  gemini: () => Promise<boolean>;
  run: (e: SpeechEngine, i: { pcm: Float32Array; wav: Buffer; language: Lang; business: Business; materialId: string; userId: string | null; holes: readonly { start: number; end: number }[] | null; log: (l: string) => void;
    /** the pool asset: words the background queue stored meanwhile are taken instead of a run (checked again inside the whisper slot) */
    assetId?: string | null;
    /** 0..1 of this engine's run (whisper.cpp's own `-pp` progress) */
    onProgress?: (p: number) => void;
    /** aborted at the engine's time limit or when the build is stopped: whisper.cpp is killed, the slot freed */
    signal?: AbortSignal }) => Promise<{ words: GWord[]; name: string }>;
};

/** Why the main speech came back empty: no engine, a time limit, or an engine error (the build says it in words, never retries a timeout). */
export type MainSpeechFailure = "timeout" | "error" | "stopped";

/** Which engines the server uses for the main video: the editor's plan; the cloud only within the sound size it takes. Pure. */
export function mainEngines(i: { business: Business; seconds: number; cloudProvider: string | null; gemini: boolean; whisper: boolean; cloudAllowed?: boolean }): SpeechEngine[] {
  // the one-shot cloud call takes ≤ maxSpeechSeconds (enginePlan), Gemini any length in pieces (owner 12.12: a whole 4:19 reel)
  const cloudAllowed = i.cloudAllowed ?? cloudAudioAllowedFor(i.business);
  return enginePlan({ business: i.business, cloudAllowed, cloudProvider: i.cloudProvider, whisper: i.whisper, gemini: i.gemini, seconds: i.seconds });
}

/**
 * Words of the main clip (its 16 kHz mono sound). `language`: the «Язык видео» the person picked (never guessed from the post).
 * Returns [] when nothing could recognise it (the director then picks by frames, and says so) — never throws.
 */
export async function recogniseMainOnServer(c: { pcm: Float32Array; assetId: string | null; materialId: string }, o: { business: Business; language: Lang | undefined; userId: string | null; onNote?: (n: string) => void; log?: (l: string) => void;
  /** 0..1 of the whole recognition (the build's job status and the start screen's percent follow it) */
  onProgress?: (p: number) => void;
  /** the build was stopped (its hard ceiling): the running engine is killed */
  signal?: AbortSignal;
  /**
   * owner 13.12 (every selected clip is listened to):
   *  - `full` (default): the captions engine — stored cloud words, else stored whisper words only when whisper is the best engine, else
   *    the brand's engines by quality;
   *  - `decide`: only to tell whether a clip talks (the screen, before «Сделать»): stored words of any engine, else whisper.cpp on our
   *    server — NEVER a cloud call (no cloud spend before the build);
   *  - `cloudOnly`: a talking clip whose words are whisper's gets the cloud engine's words for its captions; no cloud engine for this
   *    brand / language → nothing runs (`noCloud`), the caller keeps the whisper words.
   */
  mode?: "full" | "decide" | "cloudOnly" }, deps: MainSpeechDeps = serverSpeechDeps): Promise<{ words: Word[]; via: "stored" | "server" | "none"; engine?: string; failed?: MainSpeechFailure; noCloud?: boolean }> {
  const log = o.log ?? (() => undefined);
  const toWords = (ws: readonly GWord[]) => fitWordsToSound(ws.map((w) => ({ text: w.text, start: w.start, end: w.end })), speechRegions(c.pcm, RATE)).map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: w.end }));
  const duration = c.pcm.length / RATE;
  const engines = mainEngines({ business: o.business, seconds: duration, cloudProvider: await deps.cloudProvider().catch(() => null), gemini: await deps.gemini().catch(() => false), whisper: await deps.whisper().catch(() => false) });
  // whisper.cpp needs the language (no detection pass); the cloud engines too — without «Язык видео» only whisper with its own detection
  const lang: Lang | undefined = o.language;
  const mode = o.mode ?? "full";
  const all = lang ? engines : engines.filter((e) => e === "whisper");
  const usable = mode === "decide" ? all.filter((e) => e === "whisper") : mode === "cloudOnly" ? all.filter((e) => e !== "whisper") : all;
  // stored words are whisper.cpp words (the background queue, earlier builds — on a long clip partly the fast model): reused only when
  // whisper is the best engine this build has; with a cloud engine first (HomeStory; Polar since the owner's 12.12 decision) the cloud
  // recognises again — the stored words were the poor «Opinga uz glot pušadiem» captions of 12.12
  // words a cloud engine already gave for this very sound (the screen's listening, an earlier build): no second recognition
  // (hot cache in memory, then the stored cloud words of asset_speech_cloud — a restart or the next build reuses them)
  const mem = c.assetId ? cachedSpeech(c.assetId, o.language ?? null) : null;
  if (mem?.words.length) { log(`main: words recognised before (${mem.engine}) ${mem.words.length}`); return { words: toWords(mem.words), via: "stored", engine: mem.engine }; }
  const kept = c.assetId && lang && deps.storedCloud ? await deps.storedCloud(c.assetId, lang).catch(() => null) : null;
  if (kept?.words.length && c.assetId) {
    rememberSpeech(c.assetId, lang ?? null, kept.words, kept.engine);
    log(`main: stored ${kept.engine} words ${kept.words.length}`);
    return { words: toWords(kept.words), via: "stored", engine: kept.engine };
  }
  if (mode === "cloudOnly" && !usable.length) { log("main: no cloud engine for this brand / language — whisper words stay"); return { words: [], via: "none", noCloud: true }; }
  if (c.assetId && mode !== "cloudOnly" && (!usable.length || usable[0] === "whisper")) {
    const have = await deps.stored(c.assetId, o.language ?? null).catch(() => null);
    if (have?.length) { log(`main: stored words ${have.length}`); return { words: toWords(have), via: "stored", engine: "whisper.cpp (stored)" }; }
  } else if (c.assetId) log(`main: stored whisper words skipped — ${usable[0]} first`);
  if (!usable.length) { log("main: no server engine"); return { words: [], via: "none" }; }
  const wav = Buffer.from(encodeWav(c.pcm, RATE));
  let timedOut = false;
  try {
    o.onNote?.("основное видео");
    const share = 1 / usable.length;
    const r = await recogniseByQuality({
      engines: usable, regions: speechRegions(c.pcm, RATE, 0, duration), duration, log,
      run: async (e, holes) => {
        // the engine's own limit (scaled to the sound) or the build's stop: the run is KILLED, never left holding the one whisper slot
        // (12.12: the timed-out run kept decoding while the build went on to a second, identical pass that waited behind it)
        const ms = engineTimeoutMs(e, holes ? holes.reduce((n, h) => n + h.end - h.start, 0) + 2 : duration);
        const k = usable.indexOf(e);
        try {
          return await withDeadline(ms, o.signal, (signal) => deps.run(e, { pcm: c.pcm, wav, language: (lang ?? "auto") as Lang, business: o.business, materialId: c.materialId, userId: o.userId, holes, log, assetId: c.assetId, signal,
            onProgress: (p) => o.onProgress?.(Math.min(0.99, (Math.max(0, k) + Math.min(1, Math.max(0, p))) * share)) }));
        } catch (err) {
          if ((err as Error).message === "ENGINE_TIMEOUT") { timedOut = true; log(`${e}: stopped at its limit ${Math.round(ms / 1000)} s for ${duration.toFixed(0)} s of sound`); }
          throw err;
        }
      },
    });
    o.onProgress?.(1);
    if (r.silent || !r.words.length) return { words: [], via: "none" };
    // stored only what the background queue itself would store (whisper.cpp words): the queue skips it next time
    if (c.assetId && lang && /^whisper/u.test(r.engine) && r.engine !== STORED_MEANWHILE) await deps.save(c.assetId, lang, r.words).catch(() => undefined);
    // a cloud engine's words: stored for this asset + language (asset_speech_cloud; whisper rows untouched) and kept hot in memory
    else if (c.assetId && !/^whisper/u.test(r.engine)) {
      rememberSpeech(c.assetId, o.language ?? null, r.words, r.engine);
      if (lang && deps.saveCloud) await deps.saveCloud(c.assetId, lang, r.engine, r.words).catch(() => undefined);
    }
    return { words: toWords(r.words), via: r.engine === STORED_MEANWHILE ? "stored" : "server", engine: r.engine };
  } catch (e) {
    log(`main: server recognition failed — ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    return { words: [], via: "none", failed: o.signal?.aborted ? "stopped" : timedOut ? "timeout" : "error" };
  }
}

/** The engine name when the background queue stored this asset's words while the build waited for the whisper slot (no run at all). */
export const STORED_MEANWHILE = "whisper.cpp (stored by the background queue)";

/** Runs `fn` with a signal aborted after `ms` or when `outer` aborts; rejects with ENGINE_TIMEOUT / the outer reason at once. */
export function withDeadline<T>(ms: number, outer: AbortSignal | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  return new Promise<T>((ok, fail) => {
    const stop = (why: Error) => { if (!ac.signal.aborted) ac.abort(why); fail(why); };
    const t = setTimeout(() => stop(new Error("ENGINE_TIMEOUT")), ms);
    const onOuter = () => stop(new Error("BUILD_STOPPED"));
    if (outer?.aborted) { clearTimeout(t); fail(new Error("BUILD_STOPPED")); return; }
    outer?.addEventListener("abort", onOuter, { once: true });
    fn(ac.signal).then((v) => { clearTimeout(t); outer?.removeEventListener("abort", onOuter); ok(v); },
      (e) => { clearTimeout(t); outer?.removeEventListener("abort", onOuter); fail((e as Error)?.message === "WHISPER_TIMEOUT" ? new Error("ENGINE_TIMEOUT") : e); });
  });
}

/** The real engines — the same calls as the editor's server job (speech-engines.ts startSpeechJob), without a project. Exported for the tests. */
export const serverSpeechDeps: MainSpeechDeps = {
  stored: async (assetId, language) => {
    const { storedSpeech } = await import("./speech-store");
    const m = await storedSpeech([assetId], language);
    return (m.get(assetId)?.words as GWord[] | undefined) ?? null;
  },
  save: async (assetId, language, words) => { const { saveSpeech } = await import("./speech-store"); await saveSpeech(assetId, language, words.map((w) => ({ text: w.text, start: w.start, end: w.end })) as never); },
  storedCloud: async (assetId, language) => {
    const { storedCloudSpeech } = await import("./speech-store");
    const m = (await storedCloudSpeech([assetId], language)).get(assetId);
    return m ? { words: m.words as GWord[], engine: m.engine } : null;
  },
  saveCloud: async (assetId, language, engine, words) => { const { saveCloudSpeech } = await import("./speech-store"); await saveCloudSpeech(assetId, language, engine, words.map((w) => ({ text: w.text, start: w.start, end: w.end })) as never); },
  whisper: async () => (await import("./whisper-local")).whisperAvailable(),
  cloudProvider: async () => (await (await import("@/lib/stt")).timedSttProvider()),
  gemini: async () => (await import("./montage-asr")).montageCloudAsrEnabled(),
  run: async (e, i) => {
    const seconds = i.pcm.length / RATE;
    if (e === "cloud") {
      const { transcribeTimedWords } = await import("@/lib/stt");
      const r = await transcribeTimedWords(i.wav, i.language, { business: i.business, userId: i.userId ?? undefined, seconds });
      if (!r) throw new Error("cloud not allowed");
      return { words: r.words, name: r.provider };
    }
    if (e === "gemini") {
      const { transcribeSegments } = await import("./montage-asr");
      // the AI log entity is the material (there is no project yet)
      const segs = seconds > 170 ? await (await import("./montage-asr")).transcribeSegmentsLong({ business: i.business, projectId: i.materialId, userId: i.userId, pcm: i.pcm, language: i.language })
        : await transcribeSegments({ business: i.business, projectId: i.materialId, userId: i.userId, wav: i.wav, seconds, language: i.language });
      const heard = { words: wordsFromSegments(i.pcm, segs), name: "gemini (segments)" };
      if (!needsAlignment(e) || !heard.words.length) return heard;
      const { alignTextToSound } = await import("./acoustic-align");
      const a = await alignTextToSound({ pcm: i.pcm, words: heard.words, language: i.language, regions: speechRegions(i.pcm, RATE, 0, seconds), duration: seconds, log: i.log });
      return a.aligned ? { words: a.words, name: `gemini text + ${a.model} times` } : heard;
    }
    const { withWhisperSlot, whisperWordsRaw } = await import("./whisper-local");
    // the journal says where the time goes (10.12: 176 s for 19 s of sound with no explanation): the wait for the one whisper slot
    // (the background pool queue), then every whisper.cpp pass (detection / greedy / beam retry) with its wall time
    const onWait = (ms: number) => i.log(`whisper: slot wait ${(ms / 1000).toFixed(1)} s`);
    const t0 = Date.now();
    if (i.holes) {
      const words: GWord[] = [];
      const wins = holeWindows(i.holes, seconds);
      for (const [n, w] of wins.entries()) {
        const part = i.pcm.subarray(Math.floor(w.start * RATE), Math.ceil(w.end * RATE));
        const r = await withWhisperSlot("montage", (signal) => whisperWordsRaw(part, RATE, i.language, { timeoutMs: engineTimeoutMs(e, w.end - w.start), signal, log: i.log, onProgress: (p) => i.onProgress?.((n + p) / wins.length) }), { onWait, signal: i.signal });
        words.push(...r.words.map((x) => ({ ...x, start: x.start + w.start, end: x.end + w.start })));
      }
      i.log(`whisper (holes): ${((Date.now() - t0) / 1000).toFixed(1)} s in all`);
      return { words, name: "whisper.cpp (holes)" };
    }
    // the background queue may have finished this very file while the build waited for the slot: its words, no second run
    const stored = i.assetId && (i.language as string) !== "auto" ? serverSpeechDeps.stored : null;
    const r = await withWhisperSlot("montage", async (signal) => {
      const have = stored ? await stored(i.assetId!, i.language).catch(() => null) : null;
      if (have?.length) return { words: have, meanwhile: true };
      // a long clip: the pieces the background queue (stopped for this build) or an earlier build already decoded are taken over, the
      // rest decoded within ≈ real time (whisper-plan.ts); every piece is stored as it is done, so a stop never loses them
      const sp = i.assetId && (i.language as string) !== "auto" ? await import("./speech-store") : null;
      const resume = sp ? await sp.partialSpeech(i.assetId!, i.language).catch(() => null) : null;
      if (resume) i.log(`whisper: taking over ${resume.words.length} words decoded before up to ${resume.upTo.toFixed(1)} s`);
      return { ...(await whisperWordsRaw(i.pcm, RATE, i.language, { timeoutMs: engineTimeoutMs(e, seconds), signal, log: i.log, onProgress: i.onProgress,
        budgetMs: interactiveBudgetMs(seconds), resume,
        onPiece: sp ? (upTo, words) => sp.savePartialSpeech(i.assetId!, i.language, upTo, words).catch(() => undefined) : undefined })), meanwhile: false };
    }, { onWait, signal: i.signal });
    if (r.meanwhile) { i.log(`whisper: words stored by the background queue meanwhile (${r.words.length}) — no run`); return { words: r.words, name: STORED_MEANWHILE }; }
    const tiers = "tiers" in r && r.tiers ? ` (pieces: ${r.tiers.best} turbo, ${r.tiers.fast} fast${r.tiers.failed ? `, ${r.tiers.failed} failed` : ""})` : "";
    const left = "unrecognised" in r && r.unrecognised?.length ? r.unrecognised.reduce((n, x) => n + x.end - x.start, 0) : 0;
    i.log(`whisper: ${seconds.toFixed(1)} s of sound → ${r.words.length} words${tiers}${left ? `, ${left.toFixed(0)} s not recognised` : ""}, ${((Date.now() - t0) / 1000).toFixed(1)} s in all (slot wait included)`);
    return { words: r.words, name: "whisper.cpp" };
  },
};
