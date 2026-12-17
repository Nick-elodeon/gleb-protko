// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { StaleGuard, FLUSH_EVENT, type FlushDetail } from "@/components/shell/stale-guard";
import { GET } from "@/app/api/version/route";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root; let host: HTMLDivElement;
const version = (build: string | null) => vi.fn(async () => (build === null ? new Response("x", { status: 500 }) : new Response(JSON.stringify({ build }), { status: 200 })));
const mount = async (build = "aaa", reload = vi.fn()) => { await act(async () => { root.render(<StaleGuard build={build} reload={reload} />); }); return reload; };
const focus = async () => { await act(async () => { window.dispatchEvent(new Event("focus")); }); };

beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("stale-tab guard", () => {
  it("GET /api/version returns the build id", async () => {
    expect(await (await GET()).json()).toEqual({ build: expect.any(String) });
  });
  it("different build: the bar with «Обновить»", async () => {
    vi.stubGlobal("fetch", version("bbb"));
    await mount("aaa"); await focus();
    expect(host.textContent).toContain("Панель обновилась — обновите страницу");
    expect(host.querySelector("button")?.textContent).toBe("Обновить");
  });
  it("same build, endpoint error or no network: nothing", async () => {
    vi.stubGlobal("fetch", version("aaa")); await mount("aaa"); await focus(); expect(host.textContent).toBe("");
    vi.stubGlobal("fetch", version(null)); await focus(); expect(host.textContent).toBe("");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); })); await focus(); expect(host.textContent).toBe("");
  });
  it("checks every 5 minutes", async () => {
    vi.useFakeTimers();
    const f = version("bbb"); vi.stubGlobal("fetch", f);
    await mount("aaa");
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000 + 10); });
    expect(f).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Панель обновилась");
  });
  it("click: editors save first (flush event), then reload; never reloads on its own", async () => {
    vi.stubGlobal("fetch", version("bbb"));
    const order: string[] = [];
    window.addEventListener(FLUSH_EVENT, (e) => (e as CustomEvent<FlushDetail>).detail.wait(new Promise((r) => setTimeout(() => { order.push("saved"); r(0); }, 20))), { once: true });
    const reload = vi.fn(() => { order.push("reload"); });
    await mount("aaa", reload); await focus();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => { host.querySelector("button")!.click(); await new Promise((r) => setTimeout(r, 60)); });
    expect(order).toEqual(["saved", "reload"]);
  });
  it("a hung save does not block the reload longer than 5 s", async () => {
    vi.stubGlobal("fetch", version("bbb"));
    const reload = vi.fn();
    await mount("aaa", reload); await focus();
    vi.useFakeTimers();
    window.addEventListener(FLUSH_EVENT, (e) => (e as CustomEvent<FlushDetail>).detail.wait(new Promise(() => undefined)), { once: true });
    await act(async () => { host.querySelector("button")!.click(); await vi.advanceTimersByTimeAsync(4_900); });
    expect(reload).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("chunk-load and server-action errors show the bar", async () => {
    vi.stubGlobal("fetch", version("aaa"));
    await mount("aaa");
    await act(async () => { window.dispatchEvent(new ErrorEvent("error", { message: "x", error: Object.assign(new Error("Loading chunk 123 failed."), { name: "ChunkLoadError" }) })); });
    expect(host.textContent).toContain("Панель обновилась");
  });
  it("unhandled rejection «Failed to find Server Action» shows the bar; other errors do not", async () => {
    vi.stubGlobal("fetch", version("aaa"));
    await mount("aaa");
    const rej = (reason: unknown) => { const e = new Event("unhandledrejection") as Event & { reason: unknown }; e.reason = reason; window.dispatchEvent(e); };
    await act(async () => { rej(new Error("boom")); });
    expect(host.textContent).toBe("");
    await act(async () => { rej(new Error('Failed to find Server Action "abc". This request might be from an older or newer deployment.')); });
    expect(host.textContent).toContain("Панель обновилась");
  });
});
