/**
 * Owner 12.12: a server-built project (`?source=` = the server draft, 197 MB) opened on his Mac with «Видео не загружено на этом
 * устройстве… [Подключить файл]», and in Chrome on «Ищу видеофайл на этом компьютере…» for ~40 s while the whole file downloaded. Now the
 * player streams the server copy at once, the whole file downloads in the background (progress, resumes after sleep / network loss,
 * never gives up silently), the steps that need it wait for it, and «Подключить файл» is only for a project with no server copy.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { downloadPercent, fetchInParts, sourcePlan, sourceScreen, SOURCE_LOAD, type DownloadProgress, type SourceFileState } from "@/lib/video-editor/client/source-load";

type Init = { headers: Record<string, string>; signal: AbortSignal };
const part = (bytes: number[], start: number, total: number) => ({ status: 206, headers: { get: (h: string) => (h === "content-range" ? `bytes ${start}-${start + bytes.length - 1}/${total}` : "video/mp4") }, blob: async () => new Blob([new Uint8Array(bytes)]) });
const startOf = (init: Init) => Number(/bytes=(\d+)/u.exec(init.headers.range)![1]);
const FILE = [1, 2, 3, 4, 5, 6, 7];

describe("план исходника: серверный проект против только-локального", () => {
  it("с серверной копией: поток с сервера, локальная копия — ярлык ≤2 с, выбора файла нет", () => {
    const p = sourcePlan("/api/pool/941c223a-0000-4000-8000-000000000000/original");
    expect(p.stream).toBe("/api/pool/941c223a-0000-4000-8000-000000000000/original");
    expect(p.localWaitMs).toBeLessThanOrEqual(2000);
    expect(p.mayPickFile).toBe(false);
  });
  it("без серверной копии: локальный поиск, потом «Подключить файл»", () => {
    for (const u of [null, undefined, ""]) {
      const p = sourcePlan(u);
      expect(p.stream).toBeNull();
      expect(p.mayPickFile).toBe(true);
      expect(p.localWaitMs).toBe(SOURCE_LOAD.localOnlyTimeoutMs);
    }
  });
  it("серверный проект никогда не показывает «Подключить файл» и «Ищу видеофайл на этом компьютере…»", () => {
    const states: SourceFileState[] = ["loading", "missing", "ready", "mismatch", "gone", "failed"];
    for (const state of states) {
      const s = sourceScreen({ server: true, state });
      expect(s).not.toBe("pick");
      expect(s).not.toBe("finding");
    }
    expect(sourceScreen({ server: true, state: "loading" })).toBe("opening");
    expect(sourceScreen({ server: true, state: "ready" })).toBe("player");
    expect(sourceScreen({ server: true, state: "gone" })).toBe("gone");
    expect(sourceScreen({ server: true, state: "failed" })).toBe("failed");
    // only-local: the lookup, then the picker
    expect(sourceScreen({ server: false, state: "loading" })).toBe("finding");
    expect(sourceScreen({ server: false, state: "missing" })).toBe("pick");
    expect(sourceScreen({ server: false, state: "mismatch" })).toBe("mismatch");
    expect(sourceScreen({ server: false, state: "ready" })).toBe("player");
  });
  it("процент загрузки: неизвестен без размера, 100 только в конце", () => {
    expect(downloadPercent(null)).toBeNull();
    expect(downloadPercent({ loaded: 5, total: null })).toBeNull();
    expect(downloadPercent({ loaded: 45, total: 100 })).toBe(45);
    expect(downloadPercent({ loaded: 999, total: 1000 })).toBe(99);
    expect(downloadPercent({ loaded: 1000, total: 1000 })).toBe(100);
  });
});

describe("фоновая загрузка: повторы, продолжение с того же байта, не сдаётся молча", () => {
  it("сеть пропала на третьей части: ждёт, продолжает с того же места (готовые части не качаются заново), прогресс виден", async () => {
    const calls: number[] = [];
    let failing = 6; // part at byte 4 fails 6 times in a row (more than `attempts`)
    const fetchImpl = async (_: string, init: Init) => {
      const s = startOf(init);
      calls.push(s);
      if (s === 4 && failing-- > 0) throw new Error("network");
      return part(FILE.slice(s, s + 2), s, FILE.length);
    };
    const seen: DownloadProgress[] = [];
    const blob = await fetchInParts("/x", { fetchImpl: fetchImpl as never, partBytes: 2, pauseMs: 1, attempts: 2, persistent: true, maxWaitMs: 5, onProgress: (p) => seen.push(p) });
    expect(blob?.size).toBe(7);
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array(FILE));
    // parts 0 and 2 once; part 4 retried until it came; part 6 once
    expect(calls.filter((c) => c === 0)).toHaveLength(1);
    expect(calls.filter((c) => c === 2)).toHaveLength(1);
    expect(calls.filter((c) => c === 4)).toHaveLength(7);
    expect(seen.some((p) => p.retrying)).toBe(true);
    expect(seen.at(-1)).toEqual({ loaded: 7, total: 7, retrying: false });
    expect(seen.filter((p) => !p.retrying).map((p) => p.loaded)).toEqual([2, 4, 6, 7]);
  });
  it("без persistent (старое поведение): после попыток — null", async () => {
    const blob = await fetchInParts("/x", { fetchImpl: (async () => { throw new Error("net"); }) as never, partBytes: 2, pauseMs: 1, attempts: 2 });
    expect(blob).toBeNull();
  });
  it("ожидание сети прерывается пробуждением (сон ноутбука / сеть вернулась) — не ждёт полную паузу", async () => {
    let wake: () => void = () => undefined;
    let down = true;
    const fetchImpl = async (_: string, init: Init) => { if (down) throw new Error("offline"); const s = startOf(init); return part(FILE.slice(s, s + 4), s, FILE.length); };
    const t0 = Date.now();
    const p = fetchInParts("/x", { fetchImpl: fetchImpl as never, partBytes: 4, pauseMs: 1, attempts: 1, persistent: true, maxWaitMs: 60_000, wake: (cb) => { wake = cb; return () => undefined; } });
    await new Promise((r) => setTimeout(r, 50));
    down = false; wake();
    expect((await p)?.size).toBe(7);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it("5xx — повтор; 410 — «файл потерян» с текстом сервера; 404 — ответ сервера (onFail), не вечный цикл", async () => {
    let n = 0;
    const flaky = async (_: string, init: Init) => (n++ < 2 ? { status: 503, headers: { get: () => null }, blob: async () => new Blob() } : part(FILE.slice(startOf(init), startOf(init) + 7), startOf(init), 7));
    expect((await fetchInParts("/x", { fetchImpl: flaky as never, partBytes: 7, pauseMs: 1, attempts: 4 }))?.size).toBe(7);

    let gone = "";
    const lost = async () => ({ status: 410, headers: { get: () => null }, blob: async () => new Blob(), text: async () => JSON.stringify({ error: "файл потерян на сервере" }) });
    expect(await fetchInParts("/x", { fetchImpl: lost as never, persistent: true, onGone: (m) => { gone = m; } })).toBeNull();
    expect(gone).toBe("файл потерян на сервере");

    let status = 0;
    const missing = async () => ({ status: 404, headers: { get: () => null }, blob: async () => new Blob() });
    expect(await fetchInParts("/x", { fetchImpl: missing as never, persistent: true, onFail: (s) => { status = s; } })).toBeNull();
    expect(status).toBe(404);
  });
  it("отмена (уход со страницы) останавливает и ожидание сети", async () => {
    const ac = new AbortController();
    const p = fetchInParts("/x", { fetchImpl: (async () => { throw new Error("offline"); }) as never, partBytes: 2, pauseMs: 1, attempts: 1, persistent: true, maxWaitMs: 60_000, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 30));
    ac.abort();
    expect(await p).toBeNull();
  });
});

describe("редактор: поток сразу, потребители ждут файл", () => {
  const ed = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
  it("серверный проект: «Подключить файл» не показывается, есть «Загружаю видео с сервера · N %»", () => {
    expect(ed).toMatch(/const screen = sourceScreen\(\{ server: !!sourceUrl, state: fileState \}\)/u);
    expect(ed).toMatch(/screen === "opening" \?/u);
    expect(ed).toMatch(/tl\("montage\.ed\.sourceLoading", \{ pct: dlPct \}\)/u);
    expect(ed).toMatch(/data-testid="source-download"/u);
    // the speech waits for the whole file instead of stopping silently
    expect(ed).toMatch(/file = await needFile\(ctl\.signal\)/u);
    expect(ed).not.toMatch(/if \(!file \|\| asrRun\.current\) return/u);
  });
  it("экспорт и кадры ждут фоновый файл", () => {
    const pub = readFileSync("src/app/(app)/content/video/[id]/panel-publish.tsx", "utf8");
    expect(pub).toMatch(/if \(ed\.sourceLoading\) \{ setAsk\(null\); setErr\(""\); setWaitFile\(\{ toPost \}\); return; \}/u);
    expect(pub).toMatch(/if \(ed\.file && ed\.audioState !== "working"\) \{ const w = waitFile; setWaitFile\(null\); void runLatest\.current\(w\.toPost\); \}/u);
    const edl = readFileSync("src/app/(app)/content/video/[id]/panel-edl.tsx", "utf8");
    expect(edl).toMatch(/ed\.file \?\? await ed\.needFile\(\)/u);
  });
  it("тексты на ru и lv", () => {
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    const lv = JSON.parse(readFileSync("src/messages/lv/montage.json", "utf8")) as Record<string, string>;
    for (const k of ["sourceOpening", "sourceLoading", "sourceRetrying", "sourceFailed", "sourceGone", "sourceRetry", "waitSource", "sourceExportFailed", "sourceWaitCancel"]) {
      expect(ru[`montage.ed.${k}`]).toBeTruthy();
      expect(lv[`montage.ed.${k}`]).toBeTruthy();
    }
    expect(ru["montage.ed.sourceLoading"]).toBe("Загружаю видео с сервера · {pct} %");
  });
});

describe("первое открытие из «Реализовать»: отмена, которую вызвал сам редактор, не показывает «Действие отменено» (12.12)", () => {
  const abort = () => new DOMException("Aborted", "AbortError");
  it("классификация: своя остановка — тихо, чужая отмена/таймаут — читать снова, настоящая ошибка — карточка", async () => {
    const { sourceReadFailure, isAbortLike } = await import("@/lib/video-editor/client/source-load");
    expect(sourceReadFailure(abort(), true)).toBe("stop");
    expect(sourceReadFailure(new Error("Браузер не смог открыть этот файл."), true)).toBe("stop");
    expect(sourceReadFailure(abort(), false)).toBe("retry");
    expect(sourceReadFailure(new DOMException("t", "TimeoutError"), false)).toBe("retry");
    expect(sourceReadFailure(new Error("Браузер не смог открыть этот файл."), false)).toBe("fail");
    expect(isAbortLike(null)).toBe(false);
  });
  it("отмена посреди чтения, которую редактор не просил (скрытая вкладка, таймаут), перезапускается сама и открывает видео", async () => {
    const { readSource } = await import("@/lib/video-editor/client/source-load");
    let calls = 0;
    const m = await readSource(async () => { calls++; if (calls < 3) throw abort(); return { width: 1080, height: 1920 }; }, { pauseMs: 1, isHidden: () => false });
    expect(m).toEqual({ width: 1080, height: 1920 });
    expect(calls).toBe(3);
  });
  it("время чтения вышло (видео в фоне не грузится): пробует снова, а не падает", async () => {
    const { readSource } = await import("@/lib/video-editor/client/source-load");
    let calls = 0;
    const m = await readSource((sig) => new Promise((res, rej) => {
      calls++;
      if (calls === 2) { res("ok"); return; }
      sig.addEventListener("abort", () => rej(abort()), { once: true }); // the first read hangs until its own time limit
    }), { timeoutMs: 5, pauseMs: 1, isHidden: () => false });
    expect(m).toBe("ok");
  });
  it("пока вкладка скрыта, попытки не считаются: потом всё равно открывается", async () => {
    const { readSource } = await import("@/lib/video-editor/client/source-load");
    let calls = 0, hidden = true;
    const m = await readSource(async () => { calls++; if (calls === 6) hidden = false; if (calls < 7) throw abort(); return 1; }, { attempts: 2, pauseMs: 1, isHidden: () => hidden });
    expect(m).toBe(1);
  });
  it("остановка самим редактором (эффект перезапустился, StrictMode, ушли со страницы) — null без ошибки", async () => {
    const { readSource } = await import("@/lib/video-editor/client/source-load");
    const ac = new AbortController();
    const p = readSource((sig) => new Promise((_res, rej) => sig.addEventListener("abort", () => rej(abort()), { once: true })), { signal: ac.signal, timeoutMs: 10_000 });
    ac.abort();
    await expect(p).resolves.toBeNull();
    await expect(readSource(async () => 1, { signal: ac.signal })).resolves.toBeNull();
  });
  it("настоящая ошибка файла — как есть (карточка «Загрузить снова»); видимые таймауты подряд — человеческий текст, не «Действие отменено»", async () => {
    const { readSource, SourceSlowError } = await import("@/lib/video-editor/client/source-load");
    await expect(readSource(async () => { throw new Error("В файле нет видео, которое умеет показывать браузер."); }, { isHidden: () => false })).rejects.toThrow("В файле нет видео");
    const e = await readSource(async () => { throw abort(); }, { attempts: 2, pauseMs: 1, isHidden: () => false, slowMessage: "Видео долго не открывается." }).catch((x) => x);
    expect(e).toBeInstanceOf(SourceSlowError);
    expect((e as Error).message).toBe("Видео долго не открывается.");
  });
  it("редактор: чтение исходника идёт через readSource с сигналом эффекта, «Действие отменено» не попадает в карточку", () => {
    const src = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(src).toContain("attachRef.current(local, false, ac.signal)");
    expect(src).not.toContain("probeVideoFile(f, AbortSignal.timeout(");
    expect(src).toMatch(/if \(signal\?\.aborted\) return;/u);
  });
});
