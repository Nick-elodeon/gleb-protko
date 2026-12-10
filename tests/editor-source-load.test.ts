/**
 * Owner 10.12: a server-built reel opened on «Ищу видеофайл на этом компьютере…» and the automatic montage («жду видео и расшифровку») waited
 * there until a page reload (a laptop woken from sleep: the lookup in the browser's storage never answered). The server copy now loads at
 * once, the local lookup never blocks it for more than ~2 s, a download frozen by a sleep is restarted, and «Можно показать ИИ кадры» is
 * on by default (owner decision 10.12), remembered off only when the person unticks it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fetchInParts, loadSource, SOURCE_LOAD, withTimeout } from "@/lib/video-editor/client/source-load";
import { FRAMES_ALLOWED_KEY, framesAllowedFrom } from "@/lib/video-editor/editor-ui";

const never = <T,>() => new Promise<T>(() => undefined);
const file = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "video/mp4" });

describe("исходник редактора: сервер сразу, локальная копия не блокирует", () => {
  it("локальный поиск завис (сон ноутбука) → видео с сервера через ~2 с", async () => {
    let serverStarted = 0;
    const t0 = Date.now();
    const got = await loadSource({ local: () => never<File | null>(), server: async () => { serverStarted = Date.now() - t0; return new Blob([new Uint8Array([9])], { type: "video/mp4" }); }, localTimeoutMs: 150 });
    expect(got?.from).toBe("server");
    // the download started at once, not after the local lookup
    expect(serverStarted).toBeLessThan(50);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(SOURCE_LOAD.localTimeoutMs).toBeLessThanOrEqual(2000);
  });
  it("локальная копия ответила быстро → она, скачивание остановлено", async () => {
    let aborted = false;
    const got = await loadSource({ local: async () => file("local.mp4"), server: (signal) => new Promise<Blob | null>((ok) => signal.addEventListener("abort", () => { aborted = true; ok(null); })) });
    expect(got?.from).toBe("local");
    expect((got?.blob as File).name).toBe("local.mp4");
    expect(aborted).toBe(true);
  });
  it("без серверной копии: локальный поиск ограничен временем, потом ручной выбор (null), не вечная загрузка", async () => {
    expect(await loadSource({ local: () => never<File | null>(), server: null, localOnlyTimeoutMs: 100 })).toBeNull();
    expect(await loadSource({ local: async () => { throw new Error("idb"); }, server: async () => null, localTimeoutMs: 50 })).toBeNull();
    expect(await withTimeout(never<number>(), 20, -1)).toBe(-1);
  });
  it("часть скачивания зависла → таймаут и повтор; «проснулись» → зависшая часть перезапускается сразу", async () => {
    const calls: string[] = [];
    let n = 0;
    const res = (body: number[], start: number, total: number) => ({ status: 206, headers: { get: (h: string) => (h === "content-range" ? `bytes ${start}-${start + body.length - 1}/${total}` : "video/mp4") }, blob: async () => new Blob([new Uint8Array(body)]) });
    const fetchImpl = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => {
      calls.push(init.headers.range);
      const k = n++;
      const start = Number(/bytes=(\d+)/u.exec(init.headers.range)![1]);
      // the first try of part 0 hangs until it is aborted
      if (k === 0) return new Promise<never>((_, fail) => init.signal.addEventListener("abort", () => fail(new Error("aborted"))));
      return Promise.resolve(res(start === 0 ? [1, 2] : [3], start, 3));
    };
    const blob = await fetchInParts("/x", { fetchImpl: fetchImpl as never, partBytes: 2, partTimeoutMs: 60, pauseMs: 1 });
    expect(blob?.size).toBe(3);
    expect(calls).toEqual(["bytes=0-1", "bytes=0-1", "bytes=2-3"]);

    // a wake-up (visibility / online) restarts a part hanging longer than nudgeAfterMs
    let wake: () => void = () => undefined;
    let m = 0;
    const hang = (_: string, init: { signal: AbortSignal }) => (m++ === 0 ? new Promise<never>((_, fail) => init.signal.addEventListener("abort", () => fail(new Error("aborted")))) : Promise.resolve({ status: 200, headers: { get: () => null }, blob: async () => new Blob([new Uint8Array([7, 7])]) }));
    const p = fetchInParts("/x", { fetchImpl: hang as never, wake: (cb) => { wake = cb; return () => undefined; }, partTimeoutMs: 600_000, pauseMs: 1 });
    await new Promise((r) => setTimeout(r, SOURCE_LOAD.nudgeAfterMs + 50));
    wake();
    expect((await p)?.size).toBe(2);
  }, 20_000);
  it("редактор: загрузка через loadSource, запоминание в браузере не ждётся, проба файла с таймаутом", () => {
    const ed = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(ed).toMatch(/loadSource\(\{\s*local: \(\) => getFile\(sourceKey\(project\.id\)\),\s*server: sourceUrl \? \(signal\) => fetchInParts\(sourceUrl, \{ signal, wake: browserWake \}\) : null/u);
    expect(ed).not.toMatch(/await putFile\(sourceKey/u);
    expect(ed).toMatch(/void putFile\(sourceKey\(project\.id\), f\)/u);
    expect(ed).toMatch(/probeVideoFile\(f, AbortSignal\.timeout\(/u);
    // the automatic montage starts by itself once the file and the words are there (no reload): it depends on the file's url / meta
    const cm = readFileSync("src/app/(app)/content/video/[id]/claude-montage.tsx", "utf8");
    expect(cm).toMatch(/if \(!ready \|\| !brand \|\| !url \|\| !video \|\| phase \|\| waitWords/u);
    expect(cm).toMatch(/\}, \[autoRun, ready, brand, canWrite, url, video, cw\.length,/u);
  });
});

describe("«Можно показать ИИ кадры из видео»: по умолчанию включено (владелец 10.12)", () => {
  it("ничего не сохранено → включено; человек снял галочку → помнится выключенным", () => {
    expect(framesAllowedFrom(null)).toBe(true);
    expect(framesAllowedFrom(undefined)).toBe(true);
    expect(framesAllowedFrom("1")).toBe(true);
    expect(framesAllowedFrom("0")).toBe(false);
    // a new key: an «off» stored under the old strict rule does not carry over
    expect(FRAMES_ALLOWED_KEY).not.toBe("gp.claudeMontage.framesAllowed");
    const cm = readFileSync("src/app/(app)/content/video/[id]/claude-montage.tsx", "utf8");
    expect(cm).toMatch(/useState\(true\);/u);
    expect(cm).toMatch(/setFramesAllowed\(framesAllowedFrom\(localStorage\.getItem\(FRAMES_KEY\)\)\)/u);
    expect(cm).toMatch(/localStorage\.setItem\(FRAMES_KEY, on \? "1" : "0"\)/u);
  });
});
