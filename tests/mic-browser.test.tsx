// @vitest-environment jsdom
/** MicButton: browser dictation (live), upload fallback, hidden cases, Polar switch. SpeechRecognition and the status API are mocked. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act, useRef, useState } from "react";

const status = vi.hoisted(() => ({ answer: { enabled: false, browser: true } as { enabled: boolean; browser?: boolean }, fail: false }));
vi.mock("@/lib/api-client", () => ({ api: vi.fn(async () => { if (status.fail) throw new Error("x"); return status.answer; }), errorMessage: (e: unknown) => String(e) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { MicButton, resetVoiceStatus, useDictation } from "@/components/ui/mic-button";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Inst = FakeSR;
const instances: Inst[] = [];
class FakeSR {
  lang = ""; continuous = false; interimResults = false;
  onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error?: string }) => void) | null = null; onend: (() => void) | null = null;
  started = 0; stopped = false;
  constructor() { instances.push(this); }
  start() { this.started++; }
  stop() { this.stopped = true; queueMicrotask(() => this.onend?.()); }
  abort() { this.onend = null; }
  say(parts: { t: string; final: boolean }[], from = 0) { this.onresult?.({ resultIndex: from, results: parts.map((p) => Object.assign([{ transcript: p.t }], { isFinal: p.final })) }); }
}

let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); await flush(); await flush(); };
const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;

function Field({ biz = "homestory" as const, browser = true }) {
  const [v, setV] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const d = useDictation(v, setV, ref);
  return <div style={{ position: "relative" }}><textarea ref={ref} value={v} onChange={(e) => setV(e.target.value)} aria-label="f" /><MicButton browser={browser} corner business={biz} onText={d.onText} onInterim={d.onInterim} /></div>;
}
const field = () => host.querySelector("textarea") as HTMLTextAreaElement;

beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  instances.length = 0; resetVoiceStatus(); status.fail = false; status.answer = { enabled: false, browser: true };
  (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeSR;
  try { localStorage.clear(); } catch { /* */ }
});
afterEach(() => { act(() => root.unmount()); host.remove(); delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition; vi.useRealTimers(); });

describe("MicButton browser dictation", () => {
  it("visible with browser support even when server STT is off", async () => {
    await mount(<Field />);
    expect(q("[data-mic]")?.getAttribute("data-mic-mode")).toBe("browser");
    expect(q("[data-mic]")?.getAttribute("aria-label")).toBe("Надиктовать");
    expect(q("[data-mic-lang]")?.textContent).toBe("RU");
  });
  it("hidden for Polar when the cloud-audio switch is off", async () => {
    status.answer = { enabled: false, browser: false };
    await mount(<Field biz={"polar" as never} />);
    expect(q("[data-mic]")).toBeNull();
  });
  it("hidden when neither browser dictation nor server STT", async () => {
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    status.answer = { enabled: false, browser: true };
    await mount(<Field />);
    expect(q("[data-mic]")).toBeNull();
  });
  it("hidden when the status request fails", async () => {
    status.fail = true; await mount(<Field />); expect(q("[data-mic]")).toBeNull();
  });
  it("opt-in: without `browser` the mic stays upload-only (hidden when server STT is off)", async () => {
    await mount(<Field browser={false} />); expect(q("[data-mic]")).toBeNull();
  });
  it("interim words show live, final text stays at the cursor, nothing is submitted", async () => {
    await mount(<Field />);
    await act(async () => { const a = field(); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!; set.call(a, "окно шторы"); a.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { field().setSelectionRange(4, 4); });
    await act(async () => { q("[data-mic]")!.click(); });
    expect(q("[data-mic]")?.textContent).toContain("Говорите… (нажмите, чтобы закончить)");
    const r = instances[0];
    expect(r.interimResults).toBe(true); expect(r.continuous).toBe(true); expect(r.lang).toBe("ru-RU");
    await act(async () => r.say([{ t: "два на", final: false }]));
    expect(field().value).toBe("окно два на шторы");
    await act(async () => r.say([{ t: "два на три", final: true }]));
    expect(field().value).toBe("окно два на три шторы");
    await act(async () => r.say([{ t: "два на три", final: true }, { t: "тюль", final: false }], 1));
    expect(field().value).toContain("два на три тюль");
    await act(async () => { q("[data-mic]")!.click(); }); await flush();
    expect(field().value).toContain("тюль"); // unfinished words are kept on stop
    expect(q("[data-mic]")?.getAttribute("data-mic")).toBe("idle");
  });
  it("auto-restarts on onend while still recording (Chrome / iOS Safari), new instance each time", async () => {
    await mount(<Field />);
    vi.useFakeTimers();
    await act(async () => { q("[data-mic]")!.click(); });
    expect(instances).toHaveLength(1);
    await act(async () => { instances[0].onend?.(); vi.advanceTimersByTime(200); });
    expect(instances).toHaveLength(2); expect(instances[1].started).toBe(1);
    expect(q("[data-mic]")?.getAttribute("data-mic")).toBe("rec");
  });
  it("stops itself after ~60 s of silence", async () => {
    await mount(<Field />);
    vi.useFakeTimers();
    await act(async () => { q("[data-mic]")!.click(); });
    await act(async () => { vi.advanceTimersByTime(61_000); });
    await act(async () => { await Promise.resolve(); });
    expect(instances[0].stopped).toBe(true);
    expect(q("[data-mic]")?.getAttribute("data-mic")).toBe("idle");
  });
  it("RU/LV switch is visible, remembered, and applied (restarts with lv-LV)", async () => {
    await mount(<Field />);
    vi.useFakeTimers();
    await act(async () => { q("[data-mic]")!.click(); });
    await act(async () => { q("[data-mic-lang]")!.click(); });
    expect(localStorage.getItem("mic.lang")).toBe("lv");
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(instances.at(-1)!.lang).toBe("lv-LV");
    expect(q("[data-mic-lang]")?.textContent).toBe("LV");
  });
  it("denied microphone: Russian error, recording ends", async () => {
    await mount(<Field />);
    await act(async () => { q("[data-mic]")!.click(); });
    await act(async () => { instances[0].onerror?.({ error: "not-allowed" }); instances[0].onend?.(); });
    expect(q("[data-mic]")?.getAttribute("data-mic")).toBe("idle");
  });
});

describe("MicButton upload fallback", () => {
  it("no browser dictation (Firefox) + server STT on → upload mode, no RU/LV chip", async () => {
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    status.answer = { enabled: true, browser: true };
    await mount(<Field />);
    expect(q("[data-mic]")?.getAttribute("data-mic-mode")).toBe("server");
    expect(q("[data-mic-lang]")).toBeNull();
  });
  it("browser supports it but Polar switch off while server says nothing → hidden (no fallback past the switch)", async () => {
    status.answer = { enabled: false, browser: false };
    await mount(<Field />); expect(q("[data-mic]")).toBeNull();
  });
});
