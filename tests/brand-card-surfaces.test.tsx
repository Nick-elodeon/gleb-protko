// @vitest-environment jsdom
/**
 * «Всё, что показано, можно нажать»: чипы стилей на экране «Видео» (миниатюры, выбор, повторное нажатие открывает карточку),
 * «Знания бренда» (редактор стиля на месте блока, готовность бренда — ссылки на места правки, нет стиля — объяснение и кнопка).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

vi.mock("@/lib/api-client", () => ({ api: vi.fn(async () => ({})), errorMessage: (e: unknown) => String(e) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/content/knowledge", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/video-editor/client/fonts", () => ({ loadBundledFace: async () => undefined, bundledFaceData: async () => [], fontFileUrl: () => "", isBundledFamily: () => true }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { POLAR_STYLE } from "@/lib/content/style-pack";
import { summaryOf } from "@/lib/content/brand-card";
import { MONTAGE_PRESETS } from "@/lib/montage/presets";
const { StylePicker } = await import("@/app/(app)/content/video/video-screen");
const { KnowledgeView } = await import("@/app/(app)/content/knowledge/knowledge-view");

let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("чипы стилей монтажа", () => {
  it("семь стилей, у каждого миниатюра в цветах и шрифте бренда; выбор и открытие карточки", async () => {
    const picked: (string | null)[] = []; let opened = 0;
    const view = summaryOf(POLAR_STYLE);
    const render = (styleId: string | null) => act(async () => { root.render(<StylePicker mode="montage" view={view} styleId={styleId} onPick={(i) => picked.push(i)} onOpen={() => { opened++; }} sample="" />); });
    await render(null);
    expect(MONTAGE_PRESETS).toHaveLength(7);
    for (const p of MONTAGE_PRESETS) {
      const chip = q(`video-style-${p.id}`)!;
      expect(chip.getAttribute("role")).toBe("radio");
      expect(chip.querySelector('[data-testid="brand-preview"]')).not.toBeNull();
    }
    expect(q("video-style-brand")!.innerHTML).toContain("Oswald");
    expect(q("video-style-what")!.textContent).toMatch(/Стиль не выбран/);
    await act(async () => { q("video-style-promo")!.click(); });
    expect(picked).toEqual(["promo"]);
    await render("promo");
    expect(q("video-style-what")!.textContent).toContain("Короткое динамичное промо");
    await act(async () => { q("video-style-promo")!.click(); });
    expect(opened).toBe(1);
    await act(async () => { q("video-style-open")!.click(); });
    expect(opened).toBe(2);
    await act(async () => { q("video-style-clear")!.click(); });
    expect(picked.at(-1)).toBeNull();
  });
  it("«Только титры»: одна строка, которая открывает ту же карточку", async () => {
    let opened = 0;
    await act(async () => { root.render(<StylePicker mode="captions" view={summaryOf(POLAR_STYLE)} styleId={null} onPick={() => undefined} onOpen={() => { opened++; }} sample="" />); });
    expect(q("video-style-captions")).not.toBeNull();
    await act(async () => { q("video-style-open")!.click(); });
    expect(opened).toBe(1);
  });
});

describe("клик по чипу стиля раскрывает редактор на месте, а не окно", () => {
  it("редактор стоит внутри блока стилей под чипами; повторное нажатие сворачивает", async () => {
    const { useBrandCard } = await import("@/components/content/brand-style-card");
    const view = summaryOf(POLAR_STYLE);
    function Host() {
      const card = useBrandCard({ businessName: () => "Polar" });
      return <StylePicker mode="montage" view={view} styleId="brand" onPick={() => undefined} onOpen={() => card.show("polar")} sample="" editor={card.element} editorOpen={card.open} />;
    }
    const { api } = await import("@/lib/api-client");
    vi.mocked(api).mockResolvedValueOnce({ style: POLAR_STYLE, customized: false, ownerSections: [], learned: { status: "idle", versions: [] }, canWrite: true, name: "Polar" });
    await act(async () => { root.render(<Host />); });
    expect(q("brand-inline")).toBeNull();
    await act(async () => { q("video-style-brand")!.click(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(q("video-styles")!.contains(q("brand-inline"))).toBe(true);
    expect(q("video-style-open")!.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { q("brand-collapse")!.click(); });
    expect(q("brand-inline")).toBeNull();
  });
});

const readiness = { ready: false, done: 1, required: 5, items: [
  { key: "style", done: true, required: true, label: "Стиль бренда", hint: "" }, { key: "voice", done: false, required: true, label: "Тон и правила", hint: "Опишите тон." },
  { key: "catalog", done: false, required: true, label: "Подтверждённые товары", hint: "Подтвердите." }, { key: "publishing", done: false, required: false, label: "Соцсеть", hint: "Подключите." },
] };
const kit = (style: unknown) => ({ name: "Polar", handle: "@polar", address: "", websiteUrl: null, bookingUrl: "", palette: ["#0B2A5B", "#3CC8C8"], logoAssetId: null, tone: "Тон", rules: [], forbiddenClaims: "", about: "", hashtags: [], style, styleCustomized: false, styleOwnerSections: [] });
const props = (style: unknown, canWrite = true) => ({ canWrite, business: "polar" as const, businesses: ["polar" as const], kit: kit(style) as never, readiness, tones: [], sources: [], items: [], counts: { candidate: 0, active: 0, hidden: 0, gone: 0, activePriced: 0 }, logos: [] });

describe("«Знания бренда»", () => {
  it("стиль — редактор на месте блока; готовность бренда — места правки", async () => {
    await act(async () => { root.render(<KnowledgeView {...props(POLAR_STYLE)} />); });
    expect(q("brand-style")!.querySelector('[data-testid="brand-card"]')).not.toBeNull();
    expect(q("brand-save")).toBeNull(); // saves itself
    expect(q("brand-autosave")).not.toBeNull();
    expect(q("ready-voice")!.tagName).toBe("BUTTON");
    expect(q("ready-catalog")!.tagName).toBe("BUTTON");
    expect(q("ready-publishing")!.tagName).toBe("A");
    expect(q("ready-publishing")!.getAttribute("href")).toBe("/settings/integrations");
    expect(q("ready-style")).toBeNull(); // done items are not links
    await act(async () => { q("ready-catalog")!.click(); });
    expect(document.body.textContent).toContain("Источники");
  });
  it("без стиля блок не пропадает: пояснение и «Изучить стиль»", async () => {
    await act(async () => { root.render(<KnowledgeView {...props(undefined)} />); });
    expect(q("brand-style-none")!.textContent).toMatch(/ещё не определён/);
    expect((q("learn-style") as HTMLButtonElement).disabled).toBe(false);
  });
  it("без права писать редактор виден, но кнопки выключены", async () => {
    await act(async () => { root.render(<KnowledgeView {...props(POLAR_STYLE, false)} />); });
    expect((q("brand-size") as HTMLInputElement).disabled).toBe(true);
    expect(q("brand-readonly")).not.toBeNull();
  });
});
