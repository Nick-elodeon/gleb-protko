/**
 * Owner 10.12, live Polar build (main 19 s + 5 b-roll, all iPhone 4K 2160×3840): 9 min for a 13 s reel — every step decoded the 4K original
 * again (24 stills per clip with one ffmpeg each, every piece, every b-roll clip). A 4K source is now decoded ONCE into a cached proxy
 * (1080×1920) reused by every step and by later builds; stills come in one pass; the cut is one ffmpeg run. Real ffmpeg on generated clips.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cachedProxy, cachedStills, cutArgs, ensureProxy, keyframeStills, keyframeTimes, keyPickExpr, pickNearest, pickStills, proxyArgs, proxyKey, proxySize, renderCut, stillsOf, stillTimes, sweepProxies } from "@/lib/video-editor/proxy";
import { probe } from "@/lib/video";

const WORK = mkdtempSync("/tmp/proxy-test-");
const SRC = path.join(WORK, "src");
let BIG = "", SMALL = "";
const ASSET = "00000000-0000-4000-8000-0000000000a1";

function gen(name: string, w: number, h: number, sec: number, fps: number, gop?: number): string {
  mkdirSync(SRC, { recursive: true });
  const out = path.join(SRC, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", String(sec), "-i", `testsrc2=s=${w}x${h}:r=${fps}`,
    "-f", "lavfi", "-t", String(sec), "-i", "sine=f=220:r=48000", "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-shortest",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "35", "-pix_fmt", "yuv420p", ...(gop ? ["-g", String(gop), "-sc_threshold", "0"] : []), out]);
  return out;
}

beforeAll(() => {
  // a vertical «4K» like the iPhone's (short, low frame rate: the test stays quick) and a phone-size one
  BIG = gen("big.mp4", 2160, 3840, 3, 10, 10);
  SMALL = gen("small.mp4", 720, 1280, 3, 25);
}, 120_000);

describe("proxy size and key", () => {
  it("4K vertical → 1080×1920; 1080p, 720p and a landscape 4K the crop needs whole → used as they are", () => {
    expect(proxySize(2160, 3840)).toEqual({ w: 1080, h: 1920 });
    expect(proxySize(3024, 4032)).toEqual({ w: 1440, h: 1920 });
    expect(proxySize(1080, 1920)).toBeNull();
    expect(proxySize(720, 1280)).toBeNull();
    expect(proxySize(3840, 2160)).toBeNull();
    expect(proxySize(0, 0)).toBeNull();
  });
  it("the key is the asset id and its size; a bad id is refused", () => {
    expect(proxyKey(ASSET, 123_456)).toBe(`${ASSET}-123456`);
    expect(proxyKey(ASSET, null)).toBe(`${ASSET}-0`);
    expect(() => proxyKey("../../etc", 1)).toThrow();
  });
  it("the proxy keeps the sound, has a short GOP and a fast preset", () => {
    const a = proxyArgs("in.mov", "out.mp4", { w: 1080, h: 1920 });
    expect(a.join(" ")).toMatch(/-map 0:a:0\?/u);
    expect(a.join(" ")).toMatch(/scale=1080:1920/u);
    expect(a).toContain("superfast");
    expect(a[a.indexOf("-g") + 1]).toBe("15");
  });
});

describe("proxy: made once, reused by the next build", () => {
  it("first call decodes the source into a 1080×1920 proxy; the second never touches the source", async () => {
    const dir = path.join(WORK, "cache1");
    let sourceCalls = 0;
    const getSource = async () => { sourceCalls++; return BIG; };
    const logs: string[] = [];
    const first = await ensureProxy({ assetId: ASSET, bytes: 1000, getSource, dir, log: (l) => logs.push(l) });
    expect(first).toMatchObject({ proxied: true, cached: false });
    expect(first.probe).toMatchObject({ width: 2160, height: 3840, hasAudio: true });
    const p = await probe(first.file);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(Math.abs(p.duration - 3)).toBeLessThan(0.15);
    expect(logs.join("\n")).toMatch(/proxy 2160×3840 3\.0 s → 1080×1920 in \d/u);
    const again = await ensureProxy({ assetId: ASSET, bytes: 1000, getSource, dir });
    expect(again).toMatchObject({ file: first.file, proxied: true, cached: true, ms: 0 });
    expect(sourceCalls).toBe(1);
    expect((await cachedProxy(ASSET, 1000, dir))?.file).toBe(first.file);
    // another size of the same id (the file was replaced) is another proxy
    expect(await cachedProxy(ASSET, 2000, dir)).toBeNull();
    // no temp leftovers
    expect(readdirSync(dir).filter((n) => n.includes(".tmp-"))).toEqual([]);
  }, 120_000);

  it("two callers at once share one run", async () => {
    const dir = path.join(WORK, "cache2");
    let sourceCalls = 0;
    const getSource = async () => { sourceCalls++; return BIG; };
    const [a, b] = await Promise.all([ensureProxy({ assetId: ASSET, bytes: 5, getSource, dir }), ensureProxy({ assetId: ASSET, bytes: 5, getSource, dir })]);
    expect(a.file).toBe(b.file);
    expect(sourceCalls).toBe(1);
  }, 120_000);

  it("a small source is used as it is (no proxy file)", async () => {
    const dir = path.join(WORK, "cache3");
    const w = await ensureProxy({ assetId: ASSET, bytes: 7, getSource: async () => SMALL, dir });
    expect(w).toMatchObject({ file: SMALL, proxied: false, cached: false });
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });

  it("old proxies go by age, then the oldest above the size cap; a stopped run leaves nothing", async () => {
    const dir = path.join(WORK, "cache4");
    mkdirSync(dir, { recursive: true });
    const now = Date.now();
    for (const [k, ageDays, size] of [["a", 10, 10], ["b", 2, 30], ["c", 1, 30]] as const) {
      writeFileSync(path.join(dir, `${ASSET.slice(0, 30)}${k}-1.mp4`), Buffer.alloc(size));
      writeFileSync(path.join(dir, `${ASSET.slice(0, 30)}${k}-1.json`), "{}");
      const t = new Date(now - ageDays * 86_400_000);
      utimesSync(path.join(dir, `${ASSET.slice(0, 30)}${k}-1.mp4`), t, t);
    }
    writeFileSync(path.join(dir, "x.tmp-1.mp4"), "x");
    utimesSync(path.join(dir, "x.tmp-1.mp4"), new Date(now - 7200_000), new Date(now - 7200_000));
    const removed = await sweepProxies(dir, { force: true, now, maxBytes: 40 });
    expect(removed).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([`${ASSET.slice(0, 30)}c-1.json`, `${ASSET.slice(0, 30)}c-1.mp4`]);

    const ac = new AbortController();
    const p = ensureProxy({ assetId: ASSET, bytes: 9, getSource: async () => { setTimeout(() => ac.abort(), 30); return BIG; }, dir: path.join(WORK, "cache5"), signal: ac.signal });
    await expect(p).rejects.toThrow();
    const c5 = path.join(WORK, "cache5");
    expect(existsSync(c5) ? readdirSync(c5).filter((n) => n.endsWith(".mp4")) : []).toEqual([]);
  }, 120_000);
});

describe("stills in one pass", () => {
  it("n evenly spaced stills of the proxy, ≤ 540 px", async () => {
    const dir = path.join(WORK, "cache1");
    const w = (await cachedProxy(ASSET, 1000, dir))!;
    const st = await stillsOf(w.file, 3, 6, WORK);
    expect(st.map((s) => s.t)).toEqual(stillTimes(3, 6));
    expect(st.length).toBe(6);
    const sharp = (await import("sharp")).default;
    const m = await sharp(st[0].jpeg).metadata();
    expect(Math.max(m.width ?? 0, m.height ?? 0)).toBeLessThanOrEqual(540);
  }, 60_000);
  it("a big source without a proxy: its key frames only, nearest to even spacing", async () => {
    const st = await keyframeStills(BIG, 3, 3, WORK);
    expect(st.length).toBe(3);
    // key frames every 1 s (gop 10 at 10 fps): 0, 1, 2
    expect(st.map((s) => s.t)).toEqual([0, 1, 2]);
    expect(keyframeTimes("n:0 pts:0 pts_time:0 \n n:1 pts:512 pts_time:1.0333 x")).toEqual([0, 1.0333]);
    expect(pickNearest([0, 1, 2, 3, 4], [0.5, 2.6, 2.7])).toEqual([0, 3, 2].sort((a, b) => a - b));
  }, 60_000);
});

describe("the cut in one ffmpeg run", () => {
  it("every piece is its own seeked input, joined by the concat filter; silence for a clip without sound", () => {
    const a = cutArgs("p.mp4", true, [{ start: 1, end: 2.5 }, { start: 4, end: 5 }], "o.mp4");
    expect(a.filter((x) => x === "-i")).toHaveLength(2);
    expect(a[a.indexOf("-filter_complex") + 1]).toMatch(/\[v0\]\[a0\]\[v1\]\[a1\]concat=n=2:v=1:a=1\[v\]\[a\]/u);
    expect(a).toContain("veryfast");
    expect(a[a.indexOf("-crf") + 1]).toBe("23");
    expect(cutArgs("p.mp4", false, [{ start: 0, end: 1 }], "o.mp4").join(" ")).toMatch(/anullsrc/u);
  });
  it("renders 1080×1920 30 fps with the sum of the pieces' length", async () => {
    const w = (await cachedProxy(ASSET, 1000, path.join(WORK, "cache1")))!;
    const out = path.join(WORK, "cut.mp4");
    await renderCut(w.file, true, [{ start: 0.2, end: 1.2 }, { start: 1.8, end: 2.9 }], out);
    const p = await probe(out);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(p.hasAudio).toBe(true);
    expect(Math.abs(p.duration - 2.1)).toBeLessThan(0.15);
  }, 60_000);
});

describe("кадры, сохранённые с прокси (повторная сборка ничего не декодирует для ИИ)", () => {
  it("прокси хранит ~2 кадра в секунду 270×480; сборка берёт ближайшие к ровной сетке", async () => {
    const dir = path.join(WORK, "cache1");
    const kept = (await cachedStills(ASSET, 1000, dir))!;
    expect(kept.length).toBeGreaterThanOrEqual(5); // 3 s / 0.5 s (the last one may fall past the end)
    const sharp = (await import("sharp")).default;
    const m = await sharp(kept[0].jpeg).metadata();
    expect([m.width, m.height]).toEqual([270, 480]);
    const picked = pickStills(kept, 3, 3);
    expect(picked).toHaveLength(3);
    picked.forEach((x, i) => expect(Math.abs(x.t - stillTimes(3, 3)[i])).toBeLessThanOrEqual(0.26));
    expect(await cachedStills(ASSET, 2000, dir)).toBeNull();
  });
});

describe("нет прокси: из 4K декодируется только нужное", () => {
  it("фильтр пакетов пропускает к декодеру только первый ключевой кадр после каждого шага", () => {
    expect(keyPickExpr(1.5)).toBe("if(key*gte(pts*tb\\,ld(0))\\,st(0\\,(floor(pts*tb/1.5000)+1)*1.5000)*0\\,1)");
  });
  it("кадры: из 30 ключевых (GOP 1 с) декодируются только 3 нужных", async () => {
    const long = gen("long.mp4", 2160, 3840, 30, 2, 2); // a key frame every second
    const work = mkdtempSync(path.join(WORK, "kf-"));
    const st = await keyframeStills(long, 30, 3, work);
    expect(st.map((x) => x.t)).toEqual([0, 10, 20]);
    expect(readdirSync(work)).toEqual([]); // the pass wrote only the 3 decoded frames, all read and removed
  }, 120_000);
  it("рендер кусков прямо из 4K: по одному куску (-ss до -i), без прокси; длина = сумма кусков", async () => {
    const a = cutArgs("src.mov", true, [{ start: 4, end: 6 }], "o.mp4", 23, true);
    expect(a.slice(0, 12)).toEqual(["-loglevel", "error", "-y", "-threads", "2", "-ss", "4.000", "-t", "2.000", "-i", "src.mov", "-filter_complex"]);
    expect(a[a.indexOf("-filter_complex") + 1]).toMatch(/flags=bilinear/u);
    const dir = path.join(WORK, "cache-none");
    const out = path.join(WORK, "cut-big.mp4");
    await renderCut(BIG, true, [{ start: 0.2, end: 1.2 }, { start: 1.8, end: 2.9 }], out, 23, true);
    const p = await probe(out);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(Math.abs(p.duration - 2.1)).toBeLessThan(0.2);
    // no proxy anywhere, no part files left
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(WORK).filter((n) => n.startsWith("cut-big.mp4."))).toEqual([]);
  }, 120_000);
});
