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

const RATE = 16_000;
type Lang = "lv" | "ru" | "en";

export type MainSpeechDeps = {
  stored: (assetId: string, language: Lang | null) => Promise<GWord[] | null>;
  save: (assetId: string, language: Lang, words: GWord[]) => Promise<void>;
  whisper: () => Promise<boolean>;
  cloudProvider: () => Promise<string | null>;
  gemini: () => Promise<boolean>;
  run: (e: SpeechEngine, i: { pcm: Float32Array; wav: Buffer; language: Lang; business: Business; materialId: string; userId: string | null; holes: readonly { start: number; end: number }[] | null; log: (l: string) => void }) => Promise<{ words: GWord[]; name: string }>;
};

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
export async function recogniseMainOnServer(c: { pcm: Float32Array; assetId: string | null; materialId: string }, o: { business: Business; language: Lang | undefined; userId: string | null; onNote?: (n: string) => void; log?: (l: string) => void }, deps: MainSpeechDeps = serverSpeechDeps): Promise<{ words: Word[]; via: "stored" | "server" | "none"; engine?: string }> {
  const log = o.log ?? (() => undefined);
  const toWords = (ws: readonly GWord[]) => fitWordsToSound(ws.map((w) => ({ text: w.text, start: w.start, end: w.end })), speechRegions(c.pcm, RATE)).map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: w.end }));
  if (c.assetId) {
    const have = await deps.stored(c.assetId, o.language ?? null).catch(() => null);
    if (have?.length) { log(`main: stored words ${have.length}`); return { words: toWords(have), via: "stored" }; }
  }
  const duration = c.pcm.length / RATE;
  const engines = mainEngines({ business: o.business, seconds: duration, cloudProvider: await deps.cloudProvider().catch(() => null), gemini: await deps.gemini().catch(() => false), whisper: await deps.whisper().catch(() => false) });
  // whisper.cpp needs the language (no detection pass); the cloud engines too — without «Язык видео» only whisper with its own detection
  const lang: Lang | undefined = o.language;
  const usable = lang ? engines : engines.filter((e) => e === "whisper");
  if (!usable.length) { log("main: no server engine"); return { words: [], via: "none" }; }
  const wav = Buffer.from(encodeWav(c.pcm, RATE));
  try {
    o.onNote?.("основное видео");
    const r = await recogniseByQuality({
      engines: usable, regions: speechRegions(c.pcm, RATE, 0, duration), duration, log,
      run: (e, holes) => withTimeout(engineTimeoutMs(e, duration), deps.run(e, { pcm: c.pcm, wav, language: (lang ?? "auto") as Lang, business: o.business, materialId: c.materialId, userId: o.userId, holes, log })),
    });
    if (r.silent || !r.words.length) return { words: [], via: "none" };
    // stored only what the background queue itself would store (whisper.cpp words): the queue skips it next time
    if (c.assetId && lang && /^whisper/u.test(r.engine)) await deps.save(c.assetId, lang, r.words).catch(() => undefined);
    return { words: toWords(r.words), via: "server", engine: r.engine };
  } catch (e) {
    log(`main: server recognition failed — ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    return { words: [], via: "none" };
  }
}

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return new Promise<T>((ok, fail) => {
    const t = setTimeout(() => fail(new Error("ENGINE_TIMEOUT")), ms);
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); fail(e); });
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
  whisper: async () => (await import("./whisper-local")).whisperAvailable(),
  cloudProvider: async () => (await import("@/lib/stt")).timedSttProvider(),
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
      for (const w of holeWindows(i.holes, seconds)) {
        const part = i.pcm.subarray(Math.floor(w.start * RATE), Math.ceil(w.end * RATE));
        const r = await withWhisperSlot("montage", (signal) => whisperWordsRaw(part, RATE, i.language, { timeoutMs: engineTimeoutMs(e, w.end - w.start), signal, log: i.log }), { onWait });
        words.push(...r.words.map((x) => ({ ...x, start: x.start + w.start, end: x.end + w.start })));
      }
      i.log(`whisper (holes): ${((Date.now() - t0) / 1000).toFixed(1)} s in all`);
      return { words, name: "whisper.cpp (holes)" };
    }
    const r = await withWhisperSlot("montage", (signal) => whisperWordsRaw(i.pcm, RATE, i.language, { timeoutMs: engineTimeoutMs(e, seconds), signal, log: i.log }), { onWait });
    i.log(`whisper: ${seconds.toFixed(1)} s of sound → ${r.words.length} words, ${((Date.now() - t0) / 1000).toFixed(1)} s in all (slot wait included)`);
    return { words: r.words, name: "whisper.cpp" };
  },
};
