/** /content/video: listening keeps polling after a failed answer; intent chips never struck through; the selection survives a reload (per business). */
import { describe, it, expect } from "vitest";
import { listenOnce, listenRetryDelay, LISTEN_FAIL_BUDGET_MS, type ListenPollIO } from "@/app/(app)/content/video/listen-poll";
import { intentChipClass } from "@/app/(app)/content/video/intent-chip";
import { readFileSync } from "node:fs";
import { intentParts, resolveIntent, roughSignals, wholeTapHolds } from "@/lib/video-editor/intent";
import { INTENT_SCHEMA } from "@/lib/video-editor/intent-ai";
import { hearingHint, understoodText } from "@/app/(app)/content/video/clip-roles";
import { clipRoles, tapClip, mainOfRoles, allRolesForBuild } from "@/lib/video-editor/new-video";
import { roughClipPick } from "@/lib/video-editor/intent";
import { parseClipPick, readIntent, clipListText } from "@/lib/video-editor/intent-ai";
import { readNewVideo, saveNewVideo, NEW_VIDEO_LAST_KEY, type SavedNewVideo } from "@/lib/video-editor/new-video";

describe("listening poll", () => {
  it("backoff 3 → 6 → 12 s, then 12 s, null after the budget", () => {
    expect([1, 2, 3, 4].map((n) => listenRetryDelay(n, 1000))).toEqual([3000, 6000, 12000, 12000]);
    expect(listenRetryDelay(9, LISTEN_FAIL_BUDGET_MS)).toBeNull();
  });
  it("one 502 does not stop it: the next answer is taken, no give-up", async () => {
    let t = 0;
    const timers: Array<() => void> = [];
    const answers: Array<"fail" | { n: number }> = ["fail", { n: 1 }, { n: 2 }];
    const got: number[] = []; const fails: Array<{ retrying: boolean; gaveUp: boolean }> = [];
    const io: ListenPollIO<{ n: number }> = {
      ask: async () => { const a = answers.shift()!; if (a === "fail") throw new Error("502"); return a; },
      onAnswer: (r) => { got.push(r.n); return r.n < 2; },
      onFail: (s) => fails.push(s), setTimer: (fn) => { timers.push(fn); return 0; }, now: () => t, isLive: () => true,
    };
    const st = { failures: 0, since: null as number | null };
    await listenOnce(io, st);
    expect(fails).toEqual([{ retrying: true, gaveUp: false, failures: 1 }]);
    while (timers.length) { t += 3000; await timers.shift()!(); await Promise.resolve(); await Promise.resolve(); }
    expect(got).toEqual([1, 2]);
    expect(fails.some((f) => f.gaveUp)).toBe(false);
  });
  it("gives up only after the failure budget", async () => {
    let t = 0; const timers: Array<() => void> = []; const fails: Array<{ gaveUp: boolean }> = [];
    const io: ListenPollIO<never> = { ask: async () => { throw new Error("502"); }, onAnswer: () => false, onFail: (s) => fails.push(s), setTimer: (fn) => { timers.push(fn); return 0; }, now: () => t, isLive: () => true };
    const st = { failures: 0, since: null as number | null };
    await listenOnce(io, st);
    for (let i = 0; i < 40 && timers.length; i++) { t += 12_000; await timers.shift()!(); await Promise.resolve(); await Promise.resolve(); }
    expect(fails.slice(0, -1).every((f) => !f.gaveUp)).toBe(true);
    expect(fails.at(-1)!.gaveUp).toBe(true);
  });
});

describe("intent chips", () => {
  it("the mode chip (целиком / нарезка) is never struck through or muted; no chip has line-through", () => {
    const r = resolveIntent({} as never, { brollCount: 2, mainSec: 30 }, { speech: "lv", captions: "lv" } as never, { whole: false });
    for (const on of [true, false]) {
      expect(intentChipClass({ id: "whole", on })).not.toMatch(/line-through|text-muted/);
    }
    for (const x of intentParts(r, 2)) for (const on of [true, false]) expect(intentChipClass({ id: x.id, on })).not.toMatch(/line-through/);
    expect(intentChipClass({ id: "plaques", on: false })).toMatch(/text-muted/);
  });
});

describe("selection survives a reload", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  const items = Array.from({ length: 7 }, (_, i) => ({ key: `m-${i}`, kind: "material" as const, materialId: `id${i}`, assetId: `a${i}`, name: `v${i}`, bytes: 10, duration: 5, business: "polar" }));
  it("7 picked materials + role taps + brief come back, per business", () => {
    const s = mem();
    const v: SavedNewVideo = { business: "polar", items, main: "m-0", brief: "нарезка", roles: { "m-1": "speaking" } };
    saveNewVideo(s, v);
    saveNewVideo(s, { business: "homestory", items: [], main: null, brief: "" });
    expect(s.getItem(NEW_VIDEO_LAST_KEY)).toBe("homestory");
    const back = readNewVideo(s, "polar")!;
    expect(back.items).toHaveLength(7);
    expect(back.roles).toEqual({ "m-1": "speaking" });
    expect(back.brief).toBe("нарезка");
    expect(readNewVideo(s, "homestory")!.items).toHaveLength(0);
  });
});

/**
 * Owner 13.12 live: 7 Polar clips showed «целиком · речь» / «только картинка (видео целиком)» and no «говорят: …» — «не понимаю где теперь
 * указать откуда брать речь». Roles are shown and tappable in every mode; whole is the default only for ONE video or explicit words.
 */
describe("speech roles in every mode; whole only for one video or explicit words", () => {
  const pair = { speech: "lv", captions: "lv" } as const;
  const none = roughSignals("");
  it("7 clips, no text → cut mode (best pieces), reason «several»", () => {
    const r = resolveIntent(none, { brollCount: 6, mainSec: 40 }, pair);
    expect(r).toMatchObject({ whole: false, wholeWhy: "several" });
    // «плашки и титры» alone with several clips is not «не резать» either (the AI is told so too)
    expect(resolveIntent(roughSignals("плашки в премиум стиле Polar и титры"), { brollCount: 6, mainSec: 260 }, pair)).toMatchObject({ whole: false, wholeWhy: "several" });
    expect(INTENT_SCHEMA.properties.keepWhole.description).toMatch(/NOT a yes/u);
  });
  it("1 long clip → whole; 1 clip + only additions → whole", () => {
    expect(resolveIntent(none, { brollCount: 0, mainSec: 259 }, pair)).toMatchObject({ whole: true, wholeWhy: "long" });
    expect(resolveIntent(roughSignals("плашки и титры"), { brollCount: 0, mainSec: 20 }, pair)).toMatchObject({ whole: true, wholeWhy: "additions" });
  });
  it("explicit «не режь» with 3 clips → whole by the text", () => {
    expect(resolveIntent(roughSignals("не режь, добавь титры"), { brollCount: 2, mainSec: 10 }, pair)).toMatchObject({ whole: true, wholeWhy: "text" });
  });
  it("a «целиком» tap made for one video never makes 7 clips whole; a tap made with several holds; the «Только титры» link (0) always", () => {
    expect(wholeTapHolds({ whole: true }, 7)).toBe(false);
    expect(resolveIntent(none, { brollCount: 6, mainSec: 40 }, pair, { whole: true })).toMatchObject({ whole: false, wholeWhy: "several" });
    expect(resolveIntent(none, { brollCount: 6, mainSec: 40 }, pair, { whole: true, wholeAt: 7 })).toMatchObject({ whole: true, wholeWhy: "person" });
    expect(resolveIntent(none, { brollCount: 0, mainSec: 40 }, pair, { whole: true })).toMatchObject({ whole: true, wholeWhy: "person" });
    expect(wholeTapHolds({ whole: true, wholeAt: 0 }, 3)).toBe(true);
    // the tap's count survives a reload
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    saveNewVideo(st, { business: "polar", items: [], main: null, brief: "", intent: { whole: true, wholeAt: 7 } });
    expect(readNewVideo(st, "polar")!.intent).toEqual({ whole: true, wholeAt: 7 });
  });
  it("the toggle is the role, whatever the mode; «целиком» is a separate mark", () => {
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    const roles = readFileSync("src/app/(app)/content/video/clip-roles.tsx", "utf8");
    expect(start).toMatch(/<ClipToggle name=\{it\.name\} role=\{role\}/u);
    expect(start).not.toMatch(/wholeBroll|whole=\{wholeMain\}|RoleChip|listeningAll/u);
    expect(start).toMatch(/data-testid="start-item-whole"[^>]*>\{t\("montage\.roles\.wholeMark"\)\}/u);
    expect(roles).not.toMatch(/montage\.roles\.(whole|brollWhole|listening|mineBroll|brollFew)"/u);
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    expect(ru["montage.roles.whole"]).toBeUndefined();
    expect(ru["montage.roles.brollWhole"]).toBeUndefined();
    expect(ru["montage.roles.wholeMark"]).toBe("целиком");
    expect(ru["montage.intent.why.several"]).toMatch(/несколько видео/u);
  });
});

/** Owner 13.12 (second pass): one plain toggle per clip, deterministic; the text is the main control; listening is only a hint. */
describe("clip toggles: Основное · речь / Подсъём", () => {
  const keys = ["a", "b", "c"];
  it("default before any touch: the first clip (or the preselected main) is «Основное», the others «Подсъём» — no waiting on listening", () => {
    expect(clipRoles(keys)).toEqual({ a: "speaking", b: "broll", c: "broll" });
    expect(clipRoles(keys, { preferMain: "c" })).toEqual({ a: "broll", b: "broll", c: "speaking" });
    expect(mainOfRoles(keys, clipRoles(keys))).toBe("a");
  });
  it("taps are honoured exactly and go to the build for every clip; the last «Основное» cannot be turned off", () => {
    let r = clipRoles(keys);
    r = tapClip(r, "c");
    expect(r).toEqual({ a: "speaking", b: "broll", c: "speaking" });
    r = tapClip(r, "a");
    expect(r).toEqual({ a: "broll", b: "broll", c: "speaking" });
    expect(tapClip(r, "c")).toEqual(r);
    const items = keys.map((k) => ({ key: k, kind: "material" as const, materialId: `m-${k}`, assetId: k, name: k, bytes: 1, duration: 5, business: "polar" }));
    expect(allRolesForBuild(items, clipRoles(keys, { taps: r }))).toEqual({ "m-a": "broll", "m-b": "broll", "m-c": "speaking" });
  });
  it("listening may flip defaults only before a touch; never overrides a tap", () => {
    const heard = (k: string) => (k === "b" ? "speaking" : k === "a" ? "broll" : null);
    expect(clipRoles(keys, { heard })).toEqual({ a: "broll", b: "speaking", c: "broll" });
    const tapped = tapClip(clipRoles(keys), "c");
    expect(clipRoles(keys, { taps: tapped, heard })).toEqual({ a: "speaking", b: "broll", c: "speaking" });
    // the hint says what was heard; nothing while listening («слушаю…» is gone)
    expect(hearingHint({ state: "speaking", reason: "speech", quote: "Es, Mārtiņš", words: 2, language: "lv" })).toBe("слышна речь: «Es, Mārtiņš»");
    expect(hearingHint({ state: "broll", reason: "silent", quote: "", words: 0, language: null })).toBe("речи нет");
    expect(hearingHint({ state: "listening", reason: "pending", quote: "", words: 0, language: null } as never)).toBe("");
  });
  it("the brief names files / order → roles as if tapped", () => {
    const names = ["IMG_2450.MOV", "IMG_2454.MOV", "IMG_2460.mov"];
    expect(roughClipPick("за основу возьми IMG_2454, из остальных интересные моменты", names)).toMatchObject({ main: [1], broll: [], base: [1] });
    expect(roughClipPick("речь из img_2454.mov и IMG_2450", names)).toMatchObject({ main: [0, 1], broll: [], base: [] });
    expect(roughClipPick("основное — второе видео", names)).toMatchObject({ main: [1], broll: [] });
    expect(roughClipPick("основное — второе видео, остальное только картинкой", names)).toMatchObject({ main: [1], broll: [0, 2] });
    expect(roughClipPick("основное — последнее видео", names)).toMatchObject({ main: [2] });
    expect(roughClipPick("сделай красиво", names)).toMatchObject({ main: [], broll: [] });
    const k = ["x", "y", "z"];
    const p = roughClipPick("основное — IMG_2454", names);
    expect(clipRoles(k, { named: { main: p.main.map((i) => k[i]), broll: p.broll.map((i) => k[i]) } })).toEqual({ x: "broll", y: "speaking", z: "broll" });
    expect(understoodText([{ name: "IMG_2454.MOV", role: "speaking" }, { name: "IMG_2450.MOV", role: "broll" }], "смех")).toBe("Понял так: основа — IMG_2454; дополнительные кадры — IMG_2450; моменты: смех");
  });
  it("the AI maps descriptions to clips (1-based numbers); a failure falls back to the phrases", async () => {
    expect(parseClipPick({ mainClips: [2], brollClips: [], moments: "абонемент" }, 3)).toEqual({ main: [1], broll: [], moments: "абонемент", base: [] });
    expect(parseClipPick({ mainClips: [9, "x"], brollClips: [1] }, 3)).toEqual({ main: [], broll: [0], moments: "", base: [] });
    expect(clipListText([{ name: "IMG_1.MOV", sec: 12.4, quote: "Kā tu?" }])).toBe("1. IMG_1.MOV, 12 s, heard: «Kā tu?»");
    const clips = [{ name: "IMG_2450.MOV" }, { name: "IMG_2454.MOV" }];
    let sent = "";
    const ask = (async (a: { messages: Array<{ content: Array<{ text: string }> }> }) => { sent = a.messages[0].content[0].text; return { text: JSON.stringify({ keepWhole: "unknown", wantsCuts: "yes", captionsOnly: "no", plaques: "unknown", captions: "unknown", broll: "yes", captionLang: "unknown", speechLang: "unknown", mainClips: [1], brollClips: [], moments: "камни" }) }; }) as never;
    const r = await readIntent("ролик с камнями за основу", { business: "polar", userId: null }, ask, clips);
    expect(sent).toContain("1. IMG_2450.MOV");
    expect(r.pick).toEqual({ main: [0], broll: [], moments: "камни", base: [] });
    const off = await readIntent("за основу IMG_2454", { business: "polar", userId: null }, (async () => { throw new Error("off"); }) as never, clips);
    expect(off).toMatchObject({ mode: "simple", pick: { main: [1], broll: [], base: [1] } });
  });
});

/** Owner 13.12, live Polar brief: «за основу» = the backbone, not «all the others muted»; the spoken moments asked for come from the others. */
describe("base vs speech: «За основу возьми IMG_2454, из остальных … диалог в фойе и где спрашивают как тебе»", () => {
  const BRIEF = "За основу возьми IMG_2454, из остальных выбери интересные моменты: диалог в фойе и где спрашивают как тебе. Титры на латышском, плашки Polar.";
  const names = ["IMG_2454.MOV", "IMG_2450.MOV", "IMG_2446.MOV", "IMG_2447.MOV", "IMG_2444.MOV", "IMG_2451.MOV", "IMG_2439.MOV"];
  const keys = names.map((n) => n.slice(4, 8));
  const named = (p: { main: number[]; broll: number[] }) => ({ main: p.main.map((i) => keys[i]), broll: p.broll.map((i) => keys[i]) });
  const heardAll = (k: string) => (k === "2451" ? "broll" : "speaking") as "speaking" | "broll";
  it("with hearing: 2454 is the base, the five heard talking are speech too, 2451 (a few words) is the picture", () => {
    const p = roughClipPick(BRIEF, names);
    expect(p).toMatchObject({ main: [0], broll: [], base: [0] });
    const roles = clipRoles(keys, { named: named(p), heard: heardAll, preferMain: "2454" });
    expect(roles).toEqual({ 2454: "speaking", 2450: "speaking", 2446: "speaking", 2447: "speaking", 2444: "speaking", 2451: "broll", 2439: "speaking" });
    expect(mainOfRoles(keys, roles, "2454")).toBe("2454");
    const line = understoodText(names.map((n, i) => ({ name: n, role: roles[keys[i]], base: i === 0 })), "диалог в фойе, где спрашивают как тебе");
    expect(line).toBe("Понял так: основа — IMG_2454; речь также из — IMG_2450, IMG_2446, IMG_2447, IMG_2444, IMG_2439; дополнительные кадры — IMG_2451; моменты: диалог в фойе, где спрашивают как тебе");
  });
  it("the AI answer: base + the clips whose quotes hold the moments; the others are not forced to the picture", () => {
    const p = parseClipPick({ baseClips: [1], mainClips: [2, 3, 4, 5, 7], brollClips: [], moments: "диалог в фойе" }, 7);
    expect(p).toEqual({ main: [0, 1, 2, 3, 4, 6], broll: [], moments: "диалог в фойе", base: [0] });
    expect(clipRoles(keys, { named: named(p), heard: heardAll, preferMain: "2454" })["2451"]).toBe("broll");
  });
  it("«остальное только картинкой» / «без звука» → every other clip is the picture, even when heard talking", () => {
    for (const b of ["За основу возьми IMG_2454, остальное только картинкой", "За основу IMG_2454; остальные без звука"]) {
      const p = roughClipPick(b, names);
      expect(p).toMatchObject({ main: [0], broll: [1, 2, 3, 4, 5, 6] });
      const roles = clipRoles(keys, { named: named(p), heard: heardAll, preferMain: "2454" });
      expect(Object.entries(roles).filter(([, r]) => r === "speaking").map(([k]) => k)).toEqual(["2454"]);
    }
  });
  it("no hearing yet: the others are not frozen as the picture — they turn «Основное» once heard talking", () => {
    const p = roughClipPick(BRIEF, names);
    expect(p.broll).toEqual([]);
    const before = clipRoles(keys, { named: named(p), heard: () => null, preferMain: "2454" });
    expect(before["2454"]).toBe("speaking");
    const after = clipRoles(keys, { named: named(p), heard: (k) => (k === "2450" ? "speaking" : null), preferMain: "2454" });
    expect(after["2450"]).toBe("speaking");
    expect(understoodText([{ name: "IMG_2454.MOV", role: "speaking", base: true }, { name: "IMG_2450.MOV", role: "broll" }])).toBe("Понял так: основа — IMG_2454; дополнительные кадры — IMG_2450");
  });
});
