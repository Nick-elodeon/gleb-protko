/**
 * Owner 10.12 (live, after the proxy change): the 18.9 s 4K main video took 146.7 s to proxy on the 2-core server, the build ≈ 500 s. The
 * proxy is now made at UPLOAD, in the background: one at a time, nice 19, never starting while a person's job waits and PAUSED (SIGSTOP)
 * while one runs — like the background speech queue. Real ffmpeg on a generated clip; the asset row, the storage and pg-boss are mocked.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import path from "node:path";

const m = vi.hoisted(() => ({ enqueue: vi.fn(), asset: null as null | Record<string, unknown>, file: "" }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: m.enqueue }));
vi.mock("@/lib/assets", async (orig) => ({ ...(await orig<typeof import("@/lib/assets")>()), getAsset: vi.fn(async () => m.asset) }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<typeof import("@/lib/storage")>()), objectToFile: vi.fn(async () => m.file) }));

import { backfillPlan, LowPriorityRunner, mayNeedProxy, prewarmAssetProxy, queueProxyPrewarm, type PrewarmState } from "@/lib/video-editor/proxy-prewarm";
import { cachedProxy, cachedStills, ensureProxy } from "@/lib/video-editor/proxy";

const WORK = mkdtempSync("/tmp/prewarm-test-");
const ASSET = "00000000-0000-4000-8000-0000000000b7";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** the state letter of a process (R running, S sleeping, T stopped) */
const procState = (pid: number) => readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /su, "").split(" ")[0];
const procNice = (pid: number) => Number(readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /su, "").split(" ")[16]);

beforeAll(() => {
  mkdirSync(WORK, { recursive: true });
  m.file = path.join(WORK, "big.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "3", "-i", "testsrc2=s=2160x3840:r=10",
    "-f", "lavfi", "-t", "3", "-i", "sine=f=220:r=48000", "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-shortest",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "35", "-g", "10", "-pix_fmt", "yuv420p", m.file]);
}, 120_000);

describe("очередь прокси при загрузке: по одному, уступает человеку", () => {
  it("по одному: второй стартует только после первого", async () => {
    const log: string[] = [];
    const r = new LowPriorityRunner(() => false, { pollMs: 10 });
    const job = (k: string) => async () => { log.push(`start ${k}`); await sleep(40); log.push(`done ${k}`); return k; };
    expect(await Promise.all([r.run(job("a")), r.run(job("b"))])).toEqual(["a", "b"]);
    expect(log).toEqual(["start a", "done a", "start b", "done b"]);
  });

  it("человек ждёт (сборка) → не стартует; освободилось → стартует", async () => {
    let busy = true;
    const states: PrewarmState[] = [];
    const r = new LowPriorityRunner(() => busy, { pollMs: 10, onState: (s) => states.push(s) });
    let started = false;
    const p = r.run(async () => { started = true; return 1; });
    await sleep(60);
    expect(started).toBe(false);
    expect(states).toContain("waiting");
    busy = false;
    expect(await p).toBe(1);
    expect(states.slice(-2)).toEqual(["running", "done"]);
  });

  it("человек начал ждать во время работы → процесс на паузе (SIGSTOP), потом продолжается (SIGCONT), ничего не теряется", async () => {
    let busy = false;
    const states: PrewarmState[] = [];
    const r = new LowPriorityRunner(() => busy, { pollMs: 20, onState: (s) => states.push(s) });
    let pid = 0;
    const p = r.run(({ onProcess }) => new Promise<number>((ok) => {
      const c = spawn("sleep", ["0.4"]);
      pid = c.pid!;
      onProcess(c);
      c.on("close", (code) => { onProcess(null); ok(code ?? -1); });
    }));
    await sleep(50);
    busy = true;
    await sleep(120);
    expect(states).toContain("paused");
    expect(procState(pid)).toBe("T");
    await sleep(500); // paused: the 0.4 s sleep is not over although 0.6 s passed
    expect(procState(pid)).toBe("T");
    busy = false;
    expect(await p).toBe(0);
    expect(states).toEqual(expect.arrayContaining(["running", "paused", "resumed", "done"]));
  });

  it("никогда не голодает: уступает не дольше maxYield подряд", async () => {
    const r = new LowPriorityRunner(() => true, { pollMs: 10, maxYieldMs: 50 });
    const t0 = Date.now();
    expect(await r.run(async () => "ran")).toBe("ran");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(45);
  });

  it("ffmpeg прокси идёт с nice 19", async () => {
    let nice = -1;
    await ensureProxy({ assetId: ASSET.replace(/7$/u, "8"), bytes: 1, dir: path.join(WORK, "nice"), getSource: async () => m.file,
      run: { lowPriority: true, onProcess: (p) => { if (p?.pid) nice = procNice(p.pid); } } });
    expect(nice).toBe(19);
  }, 120_000);
});

describe("прокси при загрузке: задача очереди и постановка", () => {
  it("4K-видео: прокси сделан в фоне и помечен «prewarmed», с кадрами для ИИ; второй раз — уже готов", async () => {
    const dir = path.join(WORK, "cache");
    m.asset = { id: ASSET, kind: "video", width: 2160, height: 3840, bytes: 123, storageKey: "pool/x.mp4", source: "telegram", deletedAt: null };
    const runner = new LowPriorityRunner(() => false, { pollMs: 10 });
    expect(await prewarmAssetProxy(ASSET, { runner, dir })).toBe("made");
    const w = await cachedProxy(ASSET, 123, dir);
    expect(w).toMatchObject({ proxied: true, cached: true, prewarmed: true });
    expect((await cachedStills(ASSET, 123, dir))?.length).toBeGreaterThanOrEqual(5);
    expect(await prewarmAssetProxy(ASSET, { runner, dir })).toBe("cached");
    // a 1080p phone video, a draft of the panel itself, a photo: nothing to do
    m.asset = { ...m.asset, width: 1080, height: 1920 };
    expect(await prewarmAssetProxy(ASSET, { runner, dir })).toBe("skip");
    m.asset = { ...m.asset, width: 2160, height: 3840, source: "system" };
    expect(await prewarmAssetProxy(ASSET, { runner, dir })).toBe("skip");
  }, 120_000);

  it("ставится одна задача на видео; маленькие и фото — не ставятся", async () => {
    m.enqueue.mockReset(); m.enqueue.mockResolvedValue("job");
    expect(await queueProxyPrewarm({ id: ASSET, kind: "video", width: 3840, height: 2160 })).toBe(true);
    expect(m.enqueue).toHaveBeenCalledWith("proxy-asset", { assetId: ASSET }, expect.objectContaining({ singletonKey: `proxy:${ASSET}` }));
    expect(await queueProxyPrewarm({ id: ASSET, kind: "video", width: 1080, height: 1920 })).toBe(false);
    expect(await queueProxyPrewarm({ id: ASSET, kind: "image", width: 4000, height: 3000 })).toBe(false);
    expect(m.enqueue).toHaveBeenCalledTimes(1);
    expect(mayNeedProxy({ kind: "video" })).toBe(true); // size unknown: the job probes it
  });

  it("досоздание за 14 дней: новые первыми, готовые и маленькие пропускаются, в пределах места в кэше", () => {
    const d = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
    const rows = [
      { id: "old", kind: "video", width: 2160, height: 3840, durationSec: 20, createdAt: d(1) },
      { id: "new", kind: "video", width: 2160, height: 3840, durationSec: 20, createdAt: d(9) },
      { id: "ready", kind: "video", width: 2160, height: 3840, durationSec: 20, createdAt: d(8) },
      { id: "small", kind: "video", width: 1080, height: 1920, durationSec: 20, createdAt: d(7) },
      { id: "mid", kind: "video", width: 2160, height: 3840, durationSec: 20, createdAt: d(5) },
    ];
    expect(backfillPlan(rows, new Set(["ready"]), 1e12)).toEqual(["new", "mid", "old"]);
    // room for two 20 s proxies only
    expect(backfillPlan(rows, new Set(["ready"]), 2 * 20 * 1.2 * 1024 ** 2 + 1)).toEqual(["new", "mid"]);
    expect(backfillPlan(rows, new Set(), 0)).toEqual([]);
  });

  it("сборка и загрузка ставят прокси в очередь (источник)", () => {
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(fm).toMatch(/for \(const id of needProxy\) await queueProxyPrewarm\(/u);
    expect(fm).not.toMatch(/ensureProxy\(/u); // a build never transcodes a whole 4K file
    expect(readFileSync("src/lib/pool/ingest.ts", "utf8")).toMatch(/queueProxyPrewarm\(\{ id: res\.assetId, kind, width, height \}\)/u);
    const wk = readFileSync("src/worker/index.ts", "utf8");
    expect(wk).toMatch(/b\.work<\{ assetId: string \}>\(Q\.proxyAsset, \{ localConcurrency: 1, batchSize: 1 \}/u);
    expect(wk).toMatch(/backfillProxies\(\)/u);
  });
});
