/** /content/video: listening keeps polling after a failed answer; intent chips never struck through; the selection survives a reload (per business). */
import { describe, it, expect } from "vitest";
import { listenOnce, listenRetryDelay, LISTEN_FAIL_BUDGET_MS, type ListenPollIO } from "@/app/(app)/content/video/listen-poll";
import { intentChipClass } from "@/app/(app)/content/video/intent-chip";
import { intentParts, resolveIntent } from "@/lib/video-editor/intent";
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
