/** /content/video: listening keeps polling after a failed answer; intent chips never struck through; the selection survives a reload (per business). */
import { describe, it, expect } from "vitest";
import { listenOnce, listenRetryDelay, LISTEN_FAIL_BUDGET_MS, type ListenPollIO } from "@/app/(app)/content/video/listen-poll";
import { intentChipClass } from "@/app/(app)/content/video/intent-chip";
import { readFileSync } from "node:fs";
import { intentParts, resolveIntent, roughSignals, wholeTapHolds } from "@/lib/video-editor/intent";
import { INTENT_SCHEMA } from "@/lib/video-editor/intent-ai";
import { roleText } from "@/app/(app)/content/video/clip-roles";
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
  it("the label is what was heard / the person's tap, whatever the mode; «целиком» is a separate mark", () => {
    const heard = { state: "speaking", reason: "speech", quote: "Kā tu?", words: 2, language: "lv" } as const;
    expect(roleText({ role: "speaking", words: 2, mine: false }, heard)).toBe("говорят: «Kā tu?»");
    expect(roleText({ role: "broll", words: 0, mine: true }, heard)).toBe("только картинка (вы выбрали)");
    expect(roleText({ role: "broll", words: 0, mine: false }, { state: "broll", reason: "silent", quote: "", words: 0, language: null })).toBe("без речи → подсъём");
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    const roles = readFileSync("src/app/(app)/content/video/clip-roles.tsx", "utf8");
    // every clip's chip is its role (no forced «broll» in whole mode), tappable; the whole mark beside it
    expect(start).toMatch(/<RoleChip name=\{it\.name\} role=\{role\} heard=\{heardOf\(it\)\}/u);
    expect(start).not.toMatch(/wholeBroll|whole=\{wholeMain\}/u);
    expect(start).toMatch(/data-testid="start-item-whole"[^>]*>\{t\("montage\.roles\.wholeMark"\)\}/u);
    expect(roles).not.toMatch(/montage\.roles\.(whole|brollWhole)"/u);
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    expect(ru["montage.roles.whole"]).toBeUndefined();
    expect(ru["montage.roles.brollWhole"]).toBeUndefined();
    expect(ru["montage.roles.wholeMark"]).toBe("целиком");
    expect(ru["montage.intent.why.several"]).toMatch(/несколько видео/u);
  });
});
