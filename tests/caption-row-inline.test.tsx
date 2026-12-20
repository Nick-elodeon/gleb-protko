// @vitest-environment jsdom
/**
 * «Титры»: текст строки — поле на месте (owner 20.12: «тыкнул на текст — и он сразу меняется, без блока и окна»):
 * строка рисуется полем, правка меняет карточку (слова и тайминги те же), Enter — к следующей, Esc — отмена, значки действий в строке,
 * время строки перематывает, чтение без права записи — поля только для чтения и без значков, раскрывающегося блока нет.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act, useState } from "react";
import { readFileSync } from "node:fs";

vi.mock("@/lib/montage/glossary", () => ({ loadGlossary: () => ({}), recordCorrection: (g: unknown) => g, saveGlossary: () => undefined }));
vi.mock("@/components/content/media-preview", () => ({ MediaPreview: () => null, MediaThumb: () => null }));
vi.mock("../src/app/(app)/content/video/[id]/graphics-menu", () => ({ GraphicsMenu: () => null }));
vi.mock("../src/app/(app)/content/video/lang-pair", () => ({ LangPairPicker: () => null }));

import { CaptionList } from "../src/app/(app)/content/video/[id]/timeline-tools";
import { wordIndexAt } from "@/lib/video-editor/word-edit";
import type { MontageDoc } from "@/lib/video-editor/doc";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!(globalThis.CSS as unknown)) (globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s };
Element.prototype.scrollIntoView = () => undefined;

const TEXT = ["Привет", "мир", "как", "дела", "у", "вас"];
const mkDoc = (): MontageDoc => ({
  duration: 30,
  words: TEXT.map((text, i) => ({ id: `w${i}`, text, start: i, end: i + 0.9 })),
  cards: [{ id: "c0", from: 0, to: 2, start: 0, end: 2.9 }, { id: "c1", from: 3, to: 5, start: 3, end: 5.9 }],
  overlays: [], zooms: [], captionOff: [], cuts: [], anims: [], inserts: [],
  style: { group: { kind: "word" }, defaultLook: "a", looks: { a: { id: "a", name: "Основной" }, b: { id: "b", name: "Яркий" } } },
}) as unknown as MontageDoc;

let root: Root, host: HTMLElement;
let seeks: number[], said: string[], latest: MontageDoc, picked: Array<string | null>;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); seeks = []; said = []; picked = []; });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function Harness({ canWrite = true, signal = 0 }: { canWrite?: boolean; signal?: number }) {
  const [proj, setProj] = useState(mkDoc);
  const [sel, setSel] = useState<string | null>(null);
  latest = proj;
  const ed = { proj, setProj: (fn: (p: MontageDoc) => MontageDoc) => setProj((p) => fn(p)), canWrite, t: 100, seekSource: (s: number) => seeks.push(s), say: (t: string) => said.push(t),
    asr: { busy: false }, langPair: { speech: "ru", captions: "ru" }, setLangPair: () => undefined, project: { business: "polar" }, file: null, sourceLoading: "" } as never;
  return <CaptionList ed={ed} selected={sel} onSelect={(id) => { picked.push(id); setSel(id); }} onRedo={() => undefined} onMake={() => undefined} onAuto={() => undefined} editSignal={signal} />;
}
const field = (i: number) => host.querySelectorAll<HTMLTextAreaElement>('[data-testid="card-text"]')[i];
const type = (el: HTMLTextAreaElement, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => { set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const key = (el: HTMLElement, k: string, o: KeyboardEventInit = {}) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o })); });
const focus = (el: HTMLElement) => act(() => { el.focus(); });
const text = (id: string) => latest.words.filter((_, i) => { const c = latest.cards.find((x) => x.id === id)!; return i >= c.from && i <= c.to; }).map((w) => w.text).join(" ");

describe("строка титров — поле на месте", () => {
  it("каждая карточка — поле с её текстом, раскрывающегося блока и окон нет", () => {
    act(() => root.render(<Harness />));
    expect(field(0).tagName).toBe("TEXTAREA");
    expect(field(0).value).toBe("Привет мир как");
    expect(field(1).value).toBe("дела у вас");
    focus(field(0));
    expect(host.querySelector('[data-testid="row-insp"]')).toBeNull();
    expect(host.querySelector('[data-testid="insp-card"]')).toBeNull();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelectorAll("textarea").length).toBe(2);
  });
  it("фокус на тексте выбирает карточку и ставит плеер на неё (без автоплея)", () => {
    act(() => root.render(<Harness />));
    focus(field(1));
    expect(picked).toEqual(["c1"]);
    expect(seeks).toEqual([3.01]);
    expect(host.querySelector('[data-card="c1"]')!.className).toContain("on");
  });
  it("клик по времени перематывает к началу карточки", () => {
    act(() => root.render(<Harness />));
    const t = host.querySelectorAll<HTMLButtonElement>('[data-testid="row-time"]')[1];
    expect(t.textContent).toMatch(/0:03/);
    act(() => t.click());
    expect(seeks).toEqual([3.01]);
    expect(picked).toEqual(["c1"]);
  });
  it("правка меняет слова карточки (звук и время неизменённых слов на месте), Enter сохраняет и переходит к следующей строке", () => {
    act(() => root.render(<Harness />));
    focus(field(0));
    type(field(0), "Привет мир какой");
    key(field(0), "Enter");
    expect(text("c0")).toBe("Привет мир какой");
    expect(latest.words[0]).toMatchObject({ start: 0, end: 0.9 });
    expect(latest.cards[0]).toMatchObject({ start: 0, end: 2.9 });
    expect(document.activeElement).toBe(field(1));
  });
  it("Esc отменяет правку строки", () => {
    act(() => root.render(<Harness />));
    focus(field(0));
    type(field(0), "совсем другое");
    key(field(0), "Escape");
    expect(text("c0")).toBe("Привет мир как");
    expect(field(0).value).toBe("Привет мир как");
    expect(document.activeElement).not.toBe(field(0));
  });
  it("Shift+Enter не завершает правку; стрелка вниз в конце текста идёт к следующей строке", () => {
    act(() => root.render(<Harness />));
    focus(field(0));
    key(field(0), "Enter", { shiftKey: true });
    expect(document.activeElement).toBe(field(0));
    field(0).setSelectionRange(field(0).value.length, field(0).value.length);
    key(field(0), "ArrowDown");
    expect(document.activeElement).toBe(field(1));
  });
  it("пустой текст скрывает карточку и говорит об этом", () => {
    act(() => root.render(<Harness />));
    focus(field(0));
    type(field(0), "  ");
    act(() => field(0).blur());
    expect(latest.cards[0].hidden).toBe(true);
    expect(said.length).toBe(1);
    expect(host.querySelector('[data-card="c0"]')!.className).toContain("off");
  });
  it("двойной клик на таймлайне (editSignal) ставит фокус в поле выбранной строки", () => {
    act(() => root.render(<Harness />));
    focus(field(1));
    act(() => field(1).blur());
    act(() => root.render(<Harness signal={1} />));
    expect(document.activeElement).toBe(field(1));
  });
});

describe("значки действий в строке", () => {
  const btn = (id: string, row = 0) => host.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`)[row];
  it("у каждого значка есть подпись и подсказка", () => {
    act(() => root.render(<Harness />));
    for (const id of ["row-accent", "row-split", "row-merge", "row-hide"]) { expect(btn(id).getAttribute("aria-label")).toBeTruthy(); expect(btn(id).title).toBe(btn(id).getAttribute("aria-label")); }
    expect(btn("row-look").getAttribute("aria-label")).toBeTruthy();
  });
  it("склеить, скрыть, вид работают прямо из строки", () => {
    act(() => root.render(<Harness />));
    act(() => btn("row-look").click());
    act(() => { const s = btn("row-look") as unknown as HTMLSelectElement; s.value = "b"; s.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(latest.cards[0].look).toBe("b");
    act(() => btn("row-hide").click());
    expect(latest.cards[0].hidden).toBe(true);
    act(() => btn("row-hide").click());
    expect(latest.cards[0].hidden).toBeFalsy();
    act(() => btn("row-merge").click());
    expect(latest.cards.length).toBe(1);
    expect(text("c0")).toBe("Привет мир как дела у вас");
  });
  it("последнюю карточку склеить нельзя; разрезать и выделить — по слову под курсором", () => {
    act(() => root.render(<Harness />));
    expect(btn("row-merge", 1).disabled).toBe(true);
    expect(btn("row-split").disabled).toBe(true); // курсора ещё нет
    focus(field(0));
    act(() => { field(0).setSelectionRange(8, 8); field(0).dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true })); }); // «ми|р»
    act(() => btn("row-accent").click());
    expect(latest.words[1].emphasis).toBe(true);
    expect(latest.words[0].emphasis).toBeFalsy();
    act(() => btn("row-split").click());
    expect(latest.cards.map((c) => [c.from, c.to])).toEqual([[0, 1], [2, 2], [3, 5]]);
  });
});

describe("только чтение", () => {
  it("поля только для чтения, значков нет, текст виден целиком", () => {
    act(() => root.render(<Harness canWrite={false} />));
    expect(field(0).readOnly).toBe(true);
    expect(field(0).value).toBe("Привет мир как");
    expect(host.querySelector('[data-testid="row-hide"]')).toBeNull();
    focus(field(0));
    key(field(0), "a");
    expect(latest.words.map((w) => w.text)).toEqual(TEXT);
  });
});

describe("чистые правила и источник", () => {
  it("wordIndexAt: слово под курсором, пробел — следующее слово, конец — последнее", () => {
    expect(wordIndexAt("Привет мир как", 0)).toBe(0);
    expect(wordIndexAt("Привет мир как", 3)).toBe(0);
    expect(wordIndexAt("Привет мир как", 7)).toBe(1);
    expect(wordIndexAt("Привет мир как", 14)).toBe(2);
    expect(wordIndexAt("Привет\nмир", 7)).toBe(1);
  });
  it("в списке нет раскрывающегося блока (ed-insp inline / row-insp)", () => {
    const src = readFileSync(`${process.cwd()}/src/app/(app)/content/video/[id]/timeline-tools.tsx`, "utf8");
    expect(src).not.toContain("row-insp");
    expect(src).not.toContain("ed-insp inline");
  });
});
