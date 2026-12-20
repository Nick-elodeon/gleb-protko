// @vitest-environment jsdom
/**
 * «Стиль бренда» — живая карточка: предпросмотр рисуется от значений пакета и меняется при правке, блок раскрывается на месте (не окно) и
 * показывает поля, правка сама сохраняется (PUT /api/content/brand только с изменёнными разделами), «Отменить последнее изменение»,
 * у того, кто не может писать, поля выключены с причиной;
 * чистые правила (что изменится от «Применить стиль бренда», «Мои стили»: переименовать и удалить).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const calls = vi.hoisted(() => ({ list: [] as { url: string; method?: string; body?: unknown }[] }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: { stylePack?: Record<string, unknown> } }) => {
    calls.list.push({ url, method: o?.method, body: o?.body });
    if (o?.method === "PUT") return { kit: { style: { ...(await import("@/lib/content/style-pack")).POLAR_STYLE, ...(o.body?.stylePack ?? {}) } } };
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/content/video", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/video-editor/client/fonts", () => ({ loadBundledFace: async () => undefined, bundledFaceData: async () => [], fontFileUrl: () => "", isBundledFamily: () => true }));

import { POLAR_STYLE, HOMESTORY_STYLE, StylePackSchema, type StylePack } from "@/lib/content/style-pack";
import { brandStyleChanges, packChanged, packProblem, previewOf, sampleWords, savedStyleOfPack, stylePackPatch, summaryOf } from "@/lib/content/brand-card";
import { montageStyleFromPack, frameFromPack } from "@/lib/video-editor/brand-style";
import { deleteSavedStyle, readSavedStyles, renameSavedStyle, saveStyle } from "@/lib/video-editor/saved-styles";
import { AUTOSAVE_MS, BrandStyleCard, BrandStylePreview, type BrandCardData } from "@/components/content/brand-style-card";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const learned = { status: "idle", versions: [] as { v: number; at: string; source: string; posts: number; label: string }[], applied: undefined };
const data = (over: Partial<BrandCardData> = {}): BrandCardData => ({ style: POLAR_STYLE, customized: false, ownerSections: [], learned, canWrite: true, name: "Polar", ...over });

describe("предпросмотр — только значения пакета", () => {
  it("шрифт, размер, цвет, акцент, высота, обводка и плашка берутся из пакета", () => {
    const p = previewOf(summaryOf(POLAR_STYLE), "Холод даёт силу");
    expect(p.ratio).toBe("9 / 16");
    expect(p.caption).toMatchObject({ fontFamily: '"Oswald", sans-serif', fontSizeCqw: 7, color: "#FFFFFF", accent: "#3CC8C8", upper: true, topPct: 66, stroke: false, shadow: true, box: null });
    expect(p.plaque).toEqual(POLAR_STYLE.video.plaque);
    expect(p.music).toEqual({ volumePct: 25, duck: true, mood: "холодный эмбиент / глубокий бит" });
  });
  it("правка значения меняет предпросмотр: размер, высота, обводка, вид, кадр", () => {
    const v = summaryOf({ ...POLAR_STYLE, video: { ...POLAR_STYLE.video, aspect: "square", subtitles: { ...POLAR_STYLE.video.subtitles, sizePct: 9, y: 0.5, stroke: true, look: "word" } } });
    const p = previewOf(v, "Холод даёт силу");
    expect(p).toMatchObject({ ratio: "1 / 1", caption: { fontSizeCqw: 9, topPct: 50, stroke: true, look: "word" } });
    expect(p.caption.lines).toEqual([[{ text: "даёт", accent: false }]]);
  });
  it("«Караоке» красит одно слово, «Пофразно» делит строки по maxWords", () => {
    expect(sampleWords("раз два три четыре пять", "karaoke", 4, 2)[0]![1]).toEqual({ text: "два", accent: true });
    expect(sampleWords("раз два три четыре пять", "phrase", 2, 2).map((l) => l.map((w) => w.text))).toEqual([["раз", "два"], ["три", "четыре"]]);
    expect(sampleWords("   ", "phrase", 3, 2)).toEqual([]);
  });
  it("плашка в рамке: цвет и непрозрачность подложки", () => {
    const v = summaryOf({ ...POLAR_STYLE, video: { ...POLAR_STYLE.video, subtitles: { ...POLAR_STYLE.video.subtitles, box: { color: "#000000", opacity: 0.5, radiusPct: 2, padPct: 3 } } } });
    expect(previewOf(v, "а б").caption.box).toEqual({ background: "rgba(0,0,0,0.5)", padCqw: 3, radiusCqw: 2 });
  });
  it("рисуется на клиенте: шрифт и цвета в разметке, плашка с названием бренда", () => {
    const html = renderToStaticMarkup(<BrandStylePreview view={summaryOf(POLAR_STYLE)} sample="Холод даёт силу" brandName="Polar" />);
    expect(html).toContain("Oswald");
    expect(html).toContain("#3CC8C8");
    expect(html).toContain('data-testid="brand-preview-plaque"');
    expect(html).toContain("Polar");
    expect(html).toContain("text-transform:uppercase");
  });
});

describe("правила пакета", () => {
  it("отправляются только изменённые разделы целиком", () => {
    const d: StylePack = { ...POLAR_STYLE, fonts: { ...POLAR_STYLE.fonts, heading: "Lora" } };
    expect(packChanged(d, POLAR_STYLE)).toBe(true);
    expect(Object.keys(stylePackPatch(d, POLAR_STYLE))).toEqual(["fonts"]);
    expect(stylePackPatch(POLAR_STYLE, POLAR_STYLE)).toEqual({});
  });
  it("битый пакет не уходит на сохранение: причина словами", () => {
    expect(packProblem(POLAR_STYLE)).toBeNull();
    expect(packProblem({ ...POLAR_STYLE, video: { ...POLAR_STYLE.video, subtitles: { ...POLAR_STYLE.video.subtitles, color: "red" } } })).toMatch(/color/);
  });
  it("«Применить стиль бренда» показывает только то, что изменится", () => {
    const brand = { style: montageStyleFromPack(POLAR_STYLE, "Polar", "polar"), frame: frameFromPack(POLAR_STYLE) };
    expect(brandStyleChanges(brand, brand)).toEqual([]);
    const other = { style: montageStyleFromPack(HOMESTORY_STYLE, "HomeStory", "homestory"), frame: { format: "source" as const, fit: "cover" as const, pan: 0.5 } };
    const ch = brandStyleChanges(other, brand);
    expect(ch.map((c) => c.key)).toEqual(expect.arrayContaining(["font", "accent", "frame"]));
    expect(ch.find((c) => c.key === "font")).toMatchObject({ from: "Manrope", to: "Oswald" });
    expect(ch.find((c) => c.key === "frame")).toMatchObject({ from: "source", to: "reel" });
  });
  it("мой стиль берёт акцент плашки, вид и деление из пакета", () => {
    expect(savedStyleOfPack(POLAR_STYLE, "Холод", "polar")).toEqual({ name: "Холод", business: "polar", accent: "#3CC8C8", look: "phrase", group: "phrase" });
    expect(savedStyleOfPack({ ...POLAR_STYLE, video: { ...POLAR_STYLE.video, subtitles: { ...POLAR_STYLE.video.subtitles, look: "word" } } }, "x", "polar").group).toBe("word");
  });
});

describe("«Мои стили»: переименовать и удалить", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
  it("переименование держит стиль на месте, занятое имя отвергается, удаление убирает только свой бизнес", () => {
    const st = mem();
    saveStyle({ name: "А", business: "polar", accent: "#111111", look: "phrase", group: "phrase" }, st);
    saveStyle({ name: "Б", business: "polar", accent: "#222222", look: "word", group: "word" }, st);
    saveStyle({ name: "А", business: "homestory", accent: "#333333", look: "phrase", group: "phrase" }, st);
    expect(renameSavedStyle("polar", "А", "Б", st)).toBeNull();
    expect(renameSavedStyle("polar", "А", "  ", st)).toBeNull();
    const r = renameSavedStyle("polar", "А", "Новый", st)!;
    expect(r.map((s) => `${s.business}:${s.name}`)).toEqual(["polar:Новый", "polar:Б", "homestory:А"]);
    expect(readSavedStyles(st)).toHaveLength(3);
    expect(deleteSavedStyle("polar", "Б", st).map((s) => s.name)).toEqual(["Новый", "А"]);
    expect(readSavedStyles(st).filter((s) => s.business === "homestory")).toHaveLength(1);
  });
});

let host: HTMLDivElement, root: Root;
beforeEach(() => { calls.list.length = 0; host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });
const q = <T extends Element = HTMLElement>(id: string) => document.body.querySelector<T>(`[data-testid="${id}"]`);
async function mount(d: BrandCardData, extra: Partial<React.ComponentProps<typeof BrandStyleCard>> = {}) {
  await act(async () => { root.render(<BrandStyleCard onClose={() => undefined} business="polar" businessName="Polar" initial={d} {...extra} />); });
}
async function setValue(el: HTMLInputElement, v: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const puts = () => calls.list.filter((c) => c.method === "PUT");

describe("карточка «Стиль бренда» на месте (не окно)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it("раскрывается блоком с предпросмотром и группами полей; окна нет, кнопки «Сохранить» нет", async () => {
    await mount(data());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(q("brand-inline")?.textContent).toContain("Стиль бренда Polar");
    for (const id of ["brand-preview", "brand-g-fonts", "brand-g-colors", "brand-g-captions", "brand-g-plaque", "brand-g-music", "brand-g-frame", "brand-undo", "brand-reset", "brand-mine", "brand-collapse"]) expect(q(id), id).not.toBeNull();
    expect(q("brand-save")).toBeNull();
    expect(q("brand-preview-music")?.textContent).toBe("Музыка: холодный эмбиент / глубокий бит, громкость 25%, тише под речь");
    expect(q("brand-reset")?.textContent).toBe("Сбросить к стилю по умолчанию");
  });
  it("кадр ролика: видео ролика стоит под титрами", async () => {
    await mount(data(), { videoUrl: "/api/pool/a/original", sample: "Холод даёт силу" });
    expect(q("brand-preview")?.querySelector("video")?.getAttribute("src")).toBe("/api/pool/a/original#t=1");
    expect(q("brand-preview-caption")?.textContent).toBe("Холод даёт силу");
  });
  it("правка меняет предпросмотр сразу и сама уходит одним запросом с изменённым разделом", async () => {
    await mount(data());
    expect(q("brand-autosave")?.textContent).toBe("");
    expect((q("brand-undo") as HTMLButtonElement).disabled).toBe(true);
    await setValue(q<HTMLInputElement>("brand-sub-accent")!, "#ff0000");
    expect(q("brand-preview-caption")?.innerHTML).not.toContain("rgb(60, 200, 200)");
    await setValue(q<HTMLInputElement>("brand-size")!, "9");
    expect(q("brand-preview-caption")?.getAttribute("data-size")).toBe("9");
    expect(q("brand-autosave")?.getAttribute("data-state")).toBe("pending");
    expect(puts()).toHaveLength(0); // the pause: nothing sent while the value is still moving
    await wait(AUTOSAVE_MS + 50);
    expect(puts()).toHaveLength(1);
    const put = puts()[0]!;
    expect(put.url).toBe("/api/content/brand?business=polar");
    const body = put.body as { stylePack: { video: StylePack["video"] } & Record<string, unknown> };
    expect(Object.keys(body.stylePack)).toEqual(["video"]);
    expect(body.stylePack.video.subtitles).toMatchObject({ accent: "#FF0000", sizePct: 9 });
    expect(StylePackSchema.safeParse({ ...POLAR_STYLE, ...body.stylePack }).success).toBe(true);
    expect(q("brand-autosave")?.textContent).toBe("Сохранено");
    expect(q("brand-autosave")?.getAttribute("data-state")).toBe("saved");
  });
  it("«Отменить последнее изменение» возвращает прежнее значение и сохраняет его", async () => {
    await mount(data());
    await setValue(q<HTMLInputElement>("brand-size")!, "9");
    await wait(AUTOSAVE_MS + 50);
    expect((q("brand-undo") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { q("brand-undo")!.click(); });
    expect(q("brand-preview-caption")?.getAttribute("data-size")).toBe("7");
    await wait(10);
    expect(puts()).toHaveLength(2);
    expect((puts()[1]!.body as { stylePack: { video: StylePack["video"] } }).stylePack.video.subtitles.sizePct).toBe(POLAR_STYLE.video.subtitles.sizePct);
    expect((q("brand-undo") as HTMLButtonElement).disabled).toBe(true);
  });
  it("ошибка сохранения видна словами и есть «Попробовать ещё раз»", async () => {
    const { api } = await import("@/lib/api-client");
    vi.mocked(api).mockRejectedValueOnce(new Error("нет связи"));
    await mount(data());
    await act(async () => { q("brand-upper")!.click(); });
    await wait(AUTOSAVE_MS + 50);
    expect(q("brand-error")?.textContent).toMatch(/нет связи/);
    expect(q("brand-autosave")?.getAttribute("data-state")).toBe("error");
    await act(async () => { q("brand-retry-save")!.click(); });
    await wait(10);
    expect(q("brand-autosave")?.getAttribute("data-state")).toBe("saved");
  });
  it("закрытие блока с ожидающей правкой не теряет её", async () => {
    await mount(data());
    await act(async () => { q("brand-upper")!.click(); });
    expect(puts()).toHaveLength(0);
    await act(async () => { root.render(<div />); });
    expect(puts()).toHaveLength(1);
  });
  it("вид титров переключается, «По слову» показывает одно слово", async () => {
    await mount(data(), { sample: "раз два три" });
    await act(async () => { q("brand-look-word")!.click(); });
    expect(q("brand-preview")?.getAttribute("data-look")).toBe("word");
    expect(q("brand-preview-caption")?.textContent).toBe("два");
  });
  it("сброс спрашивает, потом шлёт apply; с изученным стилем кнопка называется «к изученному»", async () => {
    await mount(data({ learned: { status: "done", applied: 1, versions: [{ v: 1, at: "2026-12-01", source: "ai", posts: 40, label: "Стиль по Instagram" }] } }));
    expect(q("brand-reset")?.textContent).toBe("Сбросить к изученному");
    await act(async () => { q("brand-reset")!.click(); });
    expect(calls.list.some((c) => c.url.includes("/style"))).toBe(false);
    await act(async () => { q("brand-reset-yes")!.click(); });
    expect(calls.list.find((c) => c.url.includes("/api/content/brand/style"))).toMatchObject({ method: "POST", body: { action: "apply" } });
  });
  it("права: без права писать всё выключено, причина словами, смотреть можно, ничего не уходит", async () => {
    await mount(data({ canWrite: false }));
    expect(q("brand-readonly")?.textContent).toMatch(/только смотреть/);
    for (const id of ["brand-undo", "brand-reset", "brand-sub-accent", "brand-size", "brand-look-word", "brand-aspect-square", "brand-mood", "brand-plaque-dark"]) expect((q(id) as HTMLInputElement).disabled, id).toBe(true);
    expect(q("brand-readonly")?.textContent).toMatch(/владелец, руководитель и SMM/);
    expect(q("brand-preview")).not.toBeNull();
    await wait(AUTOSAVE_MS + 50);
    expect(puts()).toHaveLength(0);
  });
  it("«Сохранить как мой стиль» кладёт стиль в этот браузер", async () => {
    localStorage.clear();
    await mount(data());
    await act(async () => { q("brand-mine")!.click(); });
    await setValue(q<HTMLInputElement>("brand-mine-name")!, "Холодный");
    await act(async () => { q("brand-mine-save")!.click(); });
    expect(readSavedStyles().map((s) => `${s.business}:${s.name}:${s.accent}`)).toEqual(["polar:Холодный:#3CC8C8"]);
  });
});
