// @vitest-environment jsdom
/**
 * Принцип владельца «тыкнул на значение — оно меняется на месте, без окна/шторки/блока»:
 *  — «Знания бренда»: запись правится полями в карточке, уход из поля сохраняет (без окна и «Сохранить»);
 *  — «Что сделать» (карусель): тон/призыв — поле вместо плашки, не окно браузера;
 *  — «Плашки автомонтажа»: текст и шрифт стоят в строке плашки, блока под списком нет;
 *  — экран «Видео»: языки видны сразу, без «Ещё настройки».
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act, useState } from "react";
import { readFileSync } from "node:fs";

const calls = vi.hoisted(() => ({ list: [] as { url: string; method?: string; body?: Record<string, unknown> }[] }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: Record<string, unknown> }) => {
    calls.list.push({ url, method: o?.method, body: o?.body });
    if (url.includes("kind=rule") || url.includes("kind=document")) return { items: [{ id: "e1", kind: "rule", title: "Всегда на «вы»", content: "Обращаемся к гостю на «вы».", status: "draft", source: "manual", updatedAt: null }] };
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/content/knowledge", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/video-editor/client/fonts", () => ({ loadBundledFace: async () => undefined, bundledFaceData: async () => [], fontFileUrl: () => "", isBundledFamily: () => true }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { ToastProvider } from "@/components/ui/toast";
import { EntriesPanel } from "../src/app/(app)/content/knowledge/entries-panel";
import { CarouselBrief } from "@/components/content/carousel/carousel-brief";
import { PlaquesPanel } from "../src/app/(app)/content/video/[id]/panel-plaques";
import { roughBriefPlan, type BriefPlan } from "@/lib/content/carousel/brief-plan";

let root: Root, host: HTMLElement;
beforeEach(() => { calls.list.length = 0; host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });
const q = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const typeIn = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => act(async () => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true }));
});
const blur = (el: HTMLElement) => act(async () => { el.focus(); el.blur(); });

describe("«Знания бренда»: запись правится в карточке", () => {
  const mount = async (canWrite = true) => { await act(async () => { root.render(<ToastProvider><EntriesPanel business="polar" canWrite={canWrite} tab="rule" /></ToastProvider>); }); };
  it("нет «Править» и окна: название, текст и статус — поля; уход из поля сохраняет одним запросом", async () => {
    await mount();
    expect(host.textContent).not.toContain("Править");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await typeIn(q<HTMLInputElement>("entry-title")!, "Всегда на «вы» и по имени");
    expect(calls.list.filter((c) => c.method === "POST")).toHaveLength(0);
    await blur(q("entry-title")!);
    const post = calls.list.filter((c) => c.method === "POST");
    expect(post).toHaveLength(1);
    expect(post[0]!.body).toMatchObject({ action: "update", id: "e1", title: "Всегда на «вы» и по имени", content: "Обращаемся к гостю на «вы».", status: "draft" });
    expect(q("entry-note")!.textContent).toBe("Сохранено");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
  it("статус меняется сразу выбором, пустое название не уходит", async () => {
    await mount();
    const sel = q<HTMLSelectElement>("entry-status")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "active"); sel.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(calls.list.find((c) => c.method === "POST")!.body).toMatchObject({ action: "update", status: "active" });
    calls.list.length = 0;
    await typeIn(q<HTMLInputElement>("entry-title")!, "  ");
    await blur(q("entry-title")!);
    expect(calls.list.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(q<HTMLInputElement>("entry-title")!.value).toBe("Всегда на «вы»");
  });
  it("без права писать — только текст, полей нет", async () => {
    await mount(false);
    expect(q("entry-title")).toBeNull();
    expect(host.textContent).toContain("Всегда на «вы»");
  });
});

describe("«Что сделать»: тон и призыв правятся на месте", () => {
  function Host({ onPlan }: { onPlan: (p: BriefPlan) => void }) {
    const brief = "5 слайдов, призыв записаться, тон тёплый";
    const [plan, setPlan] = useState<BriefPlan>(() => roughBriefPlan(brief, []));
    return <CarouselBrief business="polar" brief={brief} onBrief={() => undefined} picked={[]} photos={[]} plan={plan} onPlan={(p) => { setPlan(p); onPlan(p); }} />;
  }
  it("нажатие превращает плашку в поле (window.prompt не зовётся), Enter сохраняет, Esc отменяет", async () => {
    const prompt = vi.spyOn(window, "prompt");
    const plans: BriefPlan[] = [];
    await act(async () => { root.render(<Host onPlan={(p) => plans.push(p)} />); });
    await act(async () => { q("understood-cta")!.click(); });
    const input = q<HTMLInputElement>("understood-cta-input")!;
    expect(input.value).toBe("записаться");
    await typeIn(input, "забронировать стол");
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(plans.at(-1)!.cta).toBe("забронировать стол");
    expect(q("understood-cta")!.textContent).toContain("забронировать стол");
    await act(async () => { q("understood-tone")!.click(); });
    await typeIn(q<HTMLInputElement>("understood-tone-input")!, "строгий");
    await act(async () => { q("understood-tone-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(plans.at(-1)!.tone).toBe("тёплый");
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("«Плашки автомонтажа»: текст и шрифт в строке", () => {
  const anim = (name: string, text: string) => ({ name, label: "Заголовок", start: 1, end: 3, props: { title: text }, fullscreen: false });
  function Host() {
    const [proj, setProj] = useState({ words: [], duration: 30, anims: [anim("a1", "Привет"), anim("a2", "Пока")], overlays: [], zooms: [] } as never);
    const [sel, setSel] = useState<string | null>(null);
    const ed = { proj, mp: proj, setProj: (fn: (p: unknown) => unknown) => setProj((p: never) => fn(p) as never), canWrite: true, selAnim: sel, setSelAnim: setSel, seekSource: () => undefined, t: 0,
      project: { business: "polar", businessName: "Polar" }, brandStyle: { label: "Стиль" }, sourceUrl: null, captionBand: undefined, plaquesShown: true, ai: { planner: false }, say: () => undefined } as never;
    return <PlaquesPanel ed={ed} />;
  }
  it("каждая плашка показывает свои поля сразу; нажатие на строку не открывает блок под списком", async () => {
    await act(async () => { root.render(<Host />); });
    const rows = host.querySelectorAll('[data-testid="anim-row"]');
    expect(rows).toHaveLength(2);
    for (const r of Array.from(rows)) expect(r.querySelector('[data-testid="plaque-texts"] input')).not.toBeNull();
    expect(q("anim-inspector")).toBeNull();
    await typeIn(rows[1]!.querySelector<HTMLInputElement>('[data-testid="plaque-texts"] input')!, "До встречи");
    expect(rows[1]!.querySelector<HTMLInputElement>('[data-testid="plaque-texts"] input')!.value).toBe("До встречи");
    expect(rows[0]!.querySelector<HTMLInputElement>('[data-testid="plaque-texts"] input')!.value).toBe("Привет");
  });
});

describe("экран «Видео»: языки видны сразу", () => {
  it("«Ещё настройки» больше не раскрывающийся блок", () => {
    const src = readFileSync("src/app/(app)/content/video/video-screen.tsx", "utf8");
    const i = src.indexOf('data-testid="video-more"');
    expect(src.slice(i - 80, i + 120)).not.toContain("<details");
    expect(src).not.toMatch(/<summary[^>]*>\{t\("video\.screen\.more"\)/u);
  });
});
