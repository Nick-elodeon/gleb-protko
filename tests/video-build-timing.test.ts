/**
 * Owner 10.12: the main speech took 176 s for 19 s of sound and the build journal could not say why. The server engine now writes the wait
 * for the one whisper slot (the background pool queue) and every whisper.cpp pass with its wall time; the whole build holds the «a person
 * is waiting» key so the background transcription stays off the 2 cores. whisper.cpp itself is mocked here (no binary in the tests).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

const slot = { waits: [] as string[] };
vi.mock("@/lib/video-editor/whisper-local", () => ({
  withWhisperSlot: vi.fn(async (prio: string, fn: (s: AbortSignal) => Promise<unknown>, opts?: { onWait?: (ms: number) => void }) => {
    slot.waits.push(prio);
    opts?.onWait?.(2500);
    return fn(new AbortController().signal);
  }),
  whisperWordsRaw: vi.fn(async (_pcm: Float32Array, _rate: number, lang: string, opts?: { log?: (l: string) => void }) => {
    opts?.log?.(`whisper large-v3-turbo-q5_0: greedy ${lang} on 3.0 s of sound, 2 threads — 4.2 s (model load + decode)`);
    return { words: [{ text: "Labrīt,", start: 0.3, end: 0.8 }, { text: "brauksim", start: 0.9, end: 1.5 }, { text: "nākamnedēļ.", start: 1.6, end: 2.4 }], language: lang };
  }),
  whisperAvailable: vi.fn(async () => true),
}));

const tone = (sec: number) => {
  const a = new Float32Array(16_000 * sec);
  for (let i = 0; i < a.length; i++) { const t = i / 16_000; a[i] = (t > 0.25 && t < 2.5 ? 0.3 : 0) * Math.sin(2 * Math.PI * 180 * t); }
  return a;
};

describe("время распознавания в журнале сборки", () => {
  it("ожидание слота whisper и каждый проход whisper.cpp — с секундами", async () => {
    const { recogniseMainOnServer, serverSpeechDeps } = await import("@/lib/video-editor/main-speech");
    const lines: string[] = [];
    const r = await recogniseMainOnServer({ pcm: tone(3), assetId: null, materialId: "00000000-0000-4000-8000-0000000000d1" }, { business: "polar", language: "lv", userId: null, log: (l) => lines.push(l) },
      { ...serverSpeechDeps, stored: async () => null, save: async () => undefined, whisper: async () => true, cloudProvider: async () => null, gemini: async () => false });
    expect(r.via).toBe("server");
    expect(r.words.map((w) => w.text)).toEqual(["Labrīt,", "brauksim", "nākamnedēļ."]);
    const log = lines.join("\n");
    expect(log).toMatch(/whisper: slot wait 2\.5 s/u);
    expect(log).toMatch(/greedy lv on 3\.0 s of sound, 2 threads — 4\.2 s/u);
    expect(log).toMatch(/whisper: 3\.0 s of sound → 3 words, [\d.]+ s in all \(slot wait included\)/u);
    expect(slot.waits).toEqual(["montage"]);
  });

  it("stored words for the same language: whisper is not run at all", async () => {
    const { recogniseMainOnServer, serverSpeechDeps } = await import("@/lib/video-editor/main-speech");
    slot.waits = [];
    const lines: string[] = [];
    const r = await recogniseMainOnServer({ pcm: tone(3), assetId: "00000000-0000-4000-8000-0000000000a9", materialId: "00000000-0000-4000-8000-0000000000d1" }, { business: "polar", language: "lv", userId: null, log: (l) => lines.push(l) },
      { ...serverSpeechDeps, stored: async (_id, lang) => (lang === "lv" ? [{ text: "Labrīt.", start: 0.3, end: 0.9 }] : null), whisper: async () => true, cloudProvider: async () => null, gemini: async () => false });
    expect(r.via).toBe("stored");
    expect(slot.waits).toEqual([]);
    expect(lines.join("\n")).toMatch(/stored words 1/u);
  });

  it("the build: a person waits for all of it; the journal times every step (source)", () => {
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(fm).toMatch(/whileInteractive\(\(\) => buildFromMaterials\(/u);
    for (const re of [/proxy reused/u, /main speech: \$\{r\.words\.length\} words via \$\{r\.via\}.* in \$\{/u, /text fix: /u, /director: \$\{\(\(Date\.now\(\) - chooseT0\)/u, /render: \$\{segments\.length\} piece\(s\) in one pass/u, /b-roll clips: \$\{inserts\.length\} of/u]) expect(fm).toMatch(re);
    // the 4K original is never decoded per piece again: the cut is one renderCut over the work file
    expect(fm).not.toMatch(/renderPiece\(/u);
    expect(fm).toMatch(/await renderCut\(src\.file/u);
    const wl = readFileSync("src/lib/video-editor/whisper-local.ts", "utf8");
    expect(wl).toMatch(/pg_advisory_xact_lock_shared\(\$\{PRIORITY_KEY\}\)/u);
    expect(wl).toMatch(/language detection \(no «Язык видео» given\)/u);
  });
});
