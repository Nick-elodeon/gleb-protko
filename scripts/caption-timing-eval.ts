/**
 * Offline eval of caption timing (owner 08.12: «some captions appear before the phrase is said, some after»). Not shipped to the UI.
 *
 *   WHISPER_BIN=…/whisper-cli npx tsx --tsconfig tsconfig.worker.json scripts/caption-timing-eval.ts <clips-dir> <ref-model> <align-model>[,<align-model>…]
 *
 * <clips-dir> holds manifest.json + 16 kHz mono WAVs made by scripts/caption-timing-eval-prep.py from real read speech (FLEURS test, CC-BY 4.0:
 * Latvian, Russian, English utterances joined with known pauses; a clean and a noisy copy). Ground truth:
 *  - utterance onsets: the energy onset of each utterance recorded alone (the first 30 ms within 25 dB of its loud part; independent of
 *    any model) — also the truth for the first word and the first caption card of every utterance;
 *  - other word starts: a large model (large-v3-turbo) with DTW on each utterance ALONE, matched to the reference text (exact matches
 *    only). Whisper's DTW puts a phrase's FIRST word late after a pause (measured: see «reference sanity»), so the first word of an
 *    utterance is scored only against the energy onset.
 * Systems (the reference text is the «Gemini text» — the text is not what is measured, the times are):
 *  (a0) today's path with PERFECT phrase segments: segment times → wordsFromSegments (VAD + syllables) — the floor of the estimate;
 *  (a)  today's path with LLM-like segment times (clip bias ±0.5 s, drift up to ±1 s over the clip, ±0.3 s noise per boundary; 5 seeds);
 *  (b)  the acoustic aligner: <align-model> with DTW on the whole clip → alignToAcoustic(text, heard).
 * Metrics: |start error| mean / median / p90 for words, caption cards (phrase grouping) and utterance onsets; % of cards off by > 0.3 s.
 */
import { readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { alignKey, alignSequences, alignToAcoustic, keySimilarity, type TWord } from "@/lib/montage/acoustic-align";
import { speechRegions } from "@/lib/montage/vad-timings";
import { groupWords, GROUP_PRESETS } from "@/lib/montage/grouping";

type Utt = { file: string; start: number; onset: number; offset: number; text: string; dur: number };
type Clip = { clip: string; lang: "lv" | "ru" | "en"; variant: string; duration: number; utterances: Utt[] };

const [dir, refModel, alignModels] = process.argv.slice(2);
if (!dir || !refModel || !alignModels) { console.error("usage: caption-timing-eval.ts <clips-dir> <ref-model> <align-model>[,…]"); process.exit(2); }

const tokensOf = (t: string) => t.split(/\s+/u).filter((x) => /[\p{L}\p{N}]/u.test(x));

function readWav(buf: Buffer): Float32Array {
  let at = 12, data = -1, size = 0;
  while (at + 8 <= buf.length) { const id = buf.toString("ascii", at, at + 4), len = buf.readUInt32LE(at + 4); if (id === "data") { data = at + 8; size = Math.min(len, buf.length - data); break; } at += 8 + len + (len % 2); }
  const out = new Float32Array(size >> 1);
  for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(data + i * 2) / 32768;
  return out;
}

let seed = 1;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

const stats = (xs: number[]) => {
  const a = xs.map(Math.abs).sort((x, y) => x - y);
  const q = (p: number) => a[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))] ?? NaN;
  return { n: a.length, mean: a.reduce((s, x) => s + x, 0) / (a.length || 1), median: q(0.5), p90: q(0.9), over03: a.filter((x) => x > 0.3).length / (a.length || 1), bias: xs.reduce((s, x) => s + x, 0) / (xs.length || 1) };
};
const fmt = (s: ReturnType<typeof stats>) => `n=${s.n} mean ${s.mean.toFixed(3)} median ${s.median.toFixed(3)} p90 ${s.p90.toFixed(3)} >0.3s ${(s.over03 * 100).toFixed(1)}% bias ${s.bias >= 0 ? "+" : ""}${s.bias.toFixed(3)}`;

async function main() {
  const { whisperTimesRaw } = await import("@/lib/video-editor/whisper-local");
  const { wordsFromSegments } = await import("@/lib/video-editor/speech-engines");
  const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Clip[];
  const refPath = path.join(dir, `ref-${path.basename(refModel)}.json`);
  const refs: Record<string, TWord[]> = await access(refPath).then(async () => JSON.parse(await readFile(refPath, "utf8")), () => ({}));
  const t0 = Date.now();
  // reference word times: the large model on each utterance alone (cached)
  for (const c of manifest) for (const [i, u] of c.utterances.entries()) {
    const key = `${c.clip.replace(/-(clean|noisy)\.wav$/u, "")}-u${i}`;
    if (refs[key]) continue;
    const pcm = readWav(await readFile(path.join(dir, `${key}.wav`)));
    const r = await whisperTimesRaw(pcm, 16_000, c.lang, refModel);
    refs[key] = r.words.map((w) => ({ text: w.text, start: +(w.start + u.start).toFixed(3), end: +(w.end + u.start).toFixed(3) }));
  }
  await writeFile(refPath, JSON.stringify(refs));
  if (Date.now() - t0 > 2000) console.log(`reference (${path.basename(refModel)}): ${((Date.now() - t0) / 1000).toFixed(0)} s`);

  const models = alignModels.split(",");
  const heardPath = path.join(dir, "heard-cache.json");
  const heardCache: Record<string, { words: TWord[]; ms: number }> = await access(heardPath).then(async () => JSON.parse(await readFile(heardPath, "utf8")), () => ({}));
  const all: Record<string, { words: number[]; cards: number[]; onsets: number[]; ms: number[]; audio: number[]; matched: number[] }> = {};
  const add = (sys: string, k: "words" | "cards" | "onsets", xs: number[]) => { ((all[sys] ??= { words: [], cards: [], onsets: [], ms: [], audio: [], matched: [] })[k]).push(...xs); };
  const refCheck: number[] = [];
  let skipped = 0;
  const byLang: Record<string, Record<string, number[]>> = {};

  for (const c of manifest) {
    const pcm = readWav(await readFile(path.join(dir, c.clip)));
    const duration = pcm.length / 16_000;
    const vad: { evenLoud?: boolean } = {};
    const regions = speechRegions(pcm, 16_000, 0, pcm.length / 16_000, { info: vad });
    // the script (= the good text) and the reference time of each of its words (only exact, reliable matches)
    const script: string[] = [], refStart: Array<number | null> = [], uttFirst: number[] = [], uttTruth: boolean[] = [];
    for (const [i, u] of c.utterances.entries()) {
      const toks = tokensOf(u.text);
      const ref = refs[`${c.clip.replace(/-(clean|noisy)\.wav$/u, "")}-u${i}`] ?? [];
      const steps = alignSequences(toks.map(alignKey), ref.map((w) => alignKey(w.text)));
      const times: Array<number | null> = toks.map(() => null);
      for (const s of steps) if (s.a0 >= 0 && s.b0 >= 0 && s.a0 === s.a1 && s.b0 === s.b1 && keySimilarity(alignKey(toks[s.a0]), alignKey(ref[s.b0].text)) >= 0.8) times[s.a0] = ref[s.b0].start;
      uttFirst.push(script.length);
      if (times[0] !== null && c.variant === "clean") refCheck.push(times[0] - u.onset);
      // the energy onset and the large model disagree by > 1.5 s (a thump or a cough before the speech): no truth for this onset
      const ambiguous = times[0] !== null && Math.abs(times[0] - u.onset) > 1.5;
      if (ambiguous && c.variant === "clean") skipped++;
      times[0] = ambiguous ? null : u.onset;
      uttTruth.push(!ambiguous);
      script.push(...toks); refStart.push(...times);
    }
    // the reference cards: the editor's phrase grouping over the reference times (words without a reliable time: interpolated)
    const refWords = script.map((t, i) => ({ id: i, text: t, start: refStart[i] ?? NaN, end: NaN }));
    for (let i = 0; i < refWords.length; i++) if (Number.isNaN(refWords[i].start)) {
      const p = refWords.slice(0, i).reverse().find((w) => !Number.isNaN(w.start)), n = refWords.slice(i + 1).find((w) => !Number.isNaN(w.start));
      refWords[i].start = p && n ? (p.start + n.start) / 2 : (p?.start ?? n?.start ?? 0);
    }
    for (let i = 0; i < refWords.length; i++) refWords[i].end = refWords[i + 1]?.start ?? refWords[i].start + 0.4;
    const cards = groupWords(refWords, GROUP_PRESETS.phrase).filter((cd) => refStart[cd.from] !== null);

    // the phrase segments an LLM returns (~3.4 s each on the owner's clip: 21 segments for 71 s): up to 7 words, cut at commas
    const segIdx: Array<[number, number]> = [];
    for (const [ui, f] of uttFirst.entries()) {
      const to = (uttFirst[ui + 1] ?? script.length) - 1;
      let a = f;
      for (let i = f; i <= to; i++) if (i === to || i - a >= 6 || (/[,;:]$/u.test(script[i]) && i - a >= 2)) { segIdx.push([a, i]); a = i + 1; }
    }
    const segTrue = segIdx.map(([a, b]) => ({ start: refWords[a].start, end: refWords[b].end, text: script.slice(a, b + 1).join(" ") }));

    const score = (sys: string, words: { start: number }[]) => {
      if (words.length !== script.length) { console.log(`  ${sys}: ${words.length} words ≠ ${script.length} (token mismatch)`); return; }
      add(sys, "words", script.map((_, i) => (refStart[i] === null ? NaN : words[i].start - refStart[i]!)).filter((x) => !Number.isNaN(x)));
      const cs = cards.map((cd) => words[cd.from].start - refStart[cd.from]!);
      add(sys, "cards", cs);
      ((byLang[sys] ??= {})[`${c.lang} ${c.variant}`] ??= []).push(...cs);
      add(sys, "onsets", c.utterances.map((u, i) => (uttTruth[i] ? words[uttFirst[i]].start - u.onset : NaN)).filter((x) => !Number.isNaN(x)));
    };

    const a0 = wordsFromSegments(pcm, segTrue);
    score("a0 estimate, perfect segments", a0);
    const jittered: TWord[][] = [];
    for (let k = 0; k < 5; k++) {
      seed = 1 + k * 7919 + c.clip.length * 31;
      const bias = (rnd() - 0.5) * 1.0, drift = (rnd() - 0.5) * 2.0;
      const j = (t: number) => t + bias + drift * (t / duration) + 0.3 * gauss();
      const segs = segTrue.map((s) => { const a = j(s.start), b = j(s.end); return { start: Math.max(0, Math.min(a, b)), end: Math.min(duration, Math.max(a, b, Math.min(a, b) + 0.3)), text: s.text }; });
      const w = wordsFromSegments(pcm, segs);
      jittered.push(w);
      score("a  estimate, LLM-like segments", w);
    }
    for (const m of models) {
      // the acoustic words of each clip are cached (alignment parameters can then be tuned without re-running the model)
      const cacheKey = `${path.basename(m)}:${c.clip}`;
      if (!heardCache[cacheKey]) {
        const t = Date.now();
        const r = await whisperTimesRaw(pcm, 16_000, c.lang, m);
        heardCache[cacheKey] = { words: r.words, ms: Date.now() - t };
        await writeFile(heardPath, JSON.stringify(heardCache));
      }
      const heard = heardCache[cacheKey], ms = heard.ms;
      ((all[`b  align ${path.basename(m)}`] ??= { words: [], cards: [], onsets: [], ms: [], audio: [], matched: [] })).ms.push(ms);
      all[`b  align ${path.basename(m)}`].audio.push(duration);
      for (const [k, base] of jittered.entries()) {
        for (const [name, opt] of [["", {}], [" (no onset pull)", { pull: 0 }], [" (pull 1.5 s)", { pull: 1.5 }]] as const) {
          const r = alignToAcoustic(base.length === script.length ? base : script.map((tx) => ({ text: tx, start: 0, end: 0 })), heard.words, { regions, duration, evenLoud: vad.evenLoud, ...opt });
          score(`b  align ${path.basename(m)}${name}`, r.words);
          if (!name && k === 0) all[`b  align ${path.basename(m)}`].matched.push(r.matched / r.total);
        }
      }
      console.log(`${c.clip}: ${path.basename(m)} ${(ms / 1000).toFixed(1)} s for ${duration.toFixed(1)} s audio, ${heard.words.length} heard words`);
    }
  }
  console.log(`\nreference sanity: large-model DTW first-word start − energy onset (clean): ${fmt(stats(refCheck))}; ${skipped} of ${refCheck.length} onsets ambiguous (> 1.5 s apart), not scored`);
  for (const [sys, r] of Object.entries(all)) {
    console.log(`\n${sys}`);
    console.log(`  words : ${fmt(stats(r.words))}`);
    console.log(`  cards : ${fmt(stats(r.cards))}`);
    console.log(`  onsets: ${fmt(stats(r.onsets))}`);
    for (const [k, xs] of Object.entries(byLang[sys] ?? {}).sort()) { const st = stats(xs); console.log(`    cards ${k.padEnd(9)} median ${st.median.toFixed(3)} p90 ${st.p90.toFixed(3)} >0.3s ${(st.over03 * 100).toFixed(1)}%`); }
    if (r.ms.length) console.log(`  speed : ${(r.ms.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s for ${r.audio.reduce((a, b) => a + b, 0).toFixed(0)} s audio (${(r.ms.reduce((a, b) => a + b, 0) / 1000 / r.audio.reduce((a, b) => a + b, 0) * 71).toFixed(1)} s per 71 s clip, ${process.env.WHISPER_THREADS ?? "2"} threads); matched ${(100 * r.matched.reduce((a, b) => a + b, 0) / (r.matched.length || 1)).toFixed(0)}% of words`);
  }
}
void main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
