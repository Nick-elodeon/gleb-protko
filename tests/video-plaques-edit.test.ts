/** Ручная правка плашек автомонтажа (перенос из Social Assist): шрифт плашки и сдвиг на предпросмотре, один и тот же в просмотре и в экспорте. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { MontageAnim, MontageProject } from "@/lib/montage/types";
import { planWithTiming, projectFromClaude, type ClaudeMontagePlan } from "@/lib/montage/claude/plan";
import { coveredByAnim } from "@/lib/montage/compose";
import { MontageDocSchema, parseDoc } from "@/lib/video-editor/doc";
import { commit, commitSince, historyOf, setLive, undo } from "@/lib/video-editor/history";
import { ADDABLE_KINDS, bandFractions, clampMove, isAddableKind, keepFonts, moveAnim, newPlaque, plaqueFontOptions, resetAnimOffset, setAnimFont, touchesBand } from "@/lib/video-editor/plaques";
import { BUNDLED_FONTS } from "@/lib/content/editor/fonts-catalog";
import { addOverlay } from "@/lib/video-editor/engine";

const look = { id: "default", name: "D", sizePct: 6, weight: 800, upper: false, lineHeight: 1.1, color: "#fff", accent: "#ff0", align: "center" as const, y: 0.7, x: 0.5, maxWidthPct: 80, maxLines: 2, wordMode: "static" as const, enter: "none" as const, exit: "none" as const };
const anims: MontageAnim[] = [
  { name: "Price", label: "от 16 €", start: 2, end: 5, fullscreen: false, box: { x: 0.1, y: 0.3, w: 0.5, h: 0.1 }, layer: { x: 0.05, y: 0.28, w: 0.6, h: 0.14 }, props: { label: "от 16 €" } },
  { name: "Full", label: "f", start: 6, end: 8, fullscreen: true, box: { x: 0, y: 0, w: 1, h: 1 } },
];
const base: MontageProject = {
  duration: 36, words: [{ id: 0, text: "цена", start: 2, end: 2.5 }], cards: [{ id: "c0", from: 0, to: 0, start: 2, end: 2.5 }], overlays: [], zooms: [], captionOff: [], anims,
  style: { id: "t", name: "T", fontFamily: "Manrope", palette: { accent: "#0f0", dark: "#000", light: "#fff", text: "#fff" }, looks: { default: look }, defaultLook: "default", group: { kind: "word" }, rules: [], minGap: 1, maxPerMinute: 4, emphasis: { numbers: false, terms: [] } },
};

describe("шрифт плашки", () => {
  it("ставится только из шрифтов приложения; пустое значение возвращает шрифт автомонтажа", () => {
    const p = setAnimFont(base, "Price", "Montserrat");
    expect(p.anims![0].font).toBe("Montserrat");
    expect(p.anims![1]).toBe(base.anims![1]);
    expect(setAnimFont(p, "Price", undefined).anims![0].font).toBeUndefined();
    expect("font" in setAnimFont(p, "Price", undefined).anims![0]).toBe(false);
    // чужое имя (Google, загруженный файл, выдумка) не принимается
    expect(setAnimFont(base, "Price", "Comic Sans MS")).toBe(base);
    expect(setAnimFont(base, "Price", "u-cmwfbh8tq0001s9px26hn8rdb")).toBe(base);
    expect(setAnimFont(base, "Нет такой", "Inter")).toBe(base);
  });
  it("после смены шрифта для проверки титров берётся весь заявленный слой (текст мог стать шире)", () => {
    expect(setAnimFont(base, "Price", "Oswald").anims![0].box).toEqual(base.anims![0].layer);
  });
  it("список для выбора — ровно встроенные шрифты", () => {
    expect(plaqueFontOptions().map((o) => o.family).sort()).toEqual(BUNDLED_FONTS.map((f) => f.family).sort());
  });
  it("при перестройке плашек автомонтажем выбранные шрифты остаются у своих плашек", () => {
    const withFont = setAnimFont(base, "Price", "Lora").anims;
    const rebuilt: MontageAnim[] = [{ name: "Price", label: "x", start: 2, end: 5, fullscreen: false }, { name: "New", label: "n", start: 9, end: 10, fullscreen: false }];
    expect(keepFonts(withFont, rebuilt)!.map((a) => a.font)).toEqual(["Lora", undefined]);
    expect(keepFonts(base.anims, rebuilt)).toBe(rebuilt);
  });
});

describe("сдвиг плашки рукой", () => {
  it("сдвиг копится, коробка и слой идут за плашкой (титры уступают ей место там, где она стоит теперь)", () => {
    const a = moveAnim(moveAnim(base, "Price", 0.1, 0.05), "Price", 0.02, -0.01).anims![0];
    expect(a.offset!.x).toBeCloseTo(0.12, 5);
    expect(a.offset!.y).toBeCloseTo(0.04, 5);
    expect(a.box!.x).toBeCloseTo(0.22, 5);
    expect(a.box!.y).toBeCloseTo(0.34, 5);
    expect(a.layer!.x).toBeCloseTo(0.17, 5);
    expect(a.layer!.y).toBeCloseTo(0.32, 5);
    expect(a.box!.w).toBe(0.5);
  });
  it("вставка на весь кадр не двигается; нулевой сдвиг ничего не меняет", () => {
    expect(moveAnim(base, "Full", 0.1, 0.1)).toBe(base);
    expect(moveAnim(base, "Price", 0, 0)).toBe(base);
  });
  it("«Вернуть на место» убирает сдвиг и возвращает коробку", () => {
    const moved = moveAnim(base, "Price", 0.2, 0.1);
    const back = resetAnimOffset(moved, "Price").anims![0];
    expect(back.offset).toBeUndefined();
    expect(back.box!.x).toBeCloseTo(0.1, 5);
    expect(back.box!.y).toBeCloseTo(0.3, 5);
    expect(back.layer!.y).toBeCloseTo(0.28, 5);
    expect(resetAnimOffset(base, "Price")).toBe(base);
  });
  it("титр прячется под плашкой там, куда её перетащили", () => {
    const fake = { measureText: (t: string) => ({ width: t.length * 30 }), font: "" } as unknown as CanvasRenderingContext2D;
    const card = base.cards[0];
    const at = (p: MontageProject) => coveredByAnim(fake, 1080, 1920, 2.2, p, card);
    expect(at(base)).toBe(false);
    // титр стоит на высоте look.y = 0.7: плашку подвинули туда (в тесте границу полосы обходим напрямую)
    const onCaption = { ...base, anims: [{ ...base.anims![0], box: { x: 0.1, y: 0.66, w: 0.8, h: 0.1 } }] };
    expect(at(onCaption)).toBe(true);
  });
});

describe("плашка не заходит на титры", () => {
  const band = bandFractions({ top: 1200, height: 160 }, 1920)!; // 0.625 … 0.708
  it("полоса в долях кадра", () => { expect(band.y0).toBeCloseTo(0.625, 5); expect(band.y1).toBeCloseTo(0.7083, 3); });
  it("сверху плашка упирается в край полосы и дальше не идёт", () => {
    const box = { x: 0.1, y: 0.5, w: 0.5, h: 0.1 };
    expect(clampMove(box, { dx: 0, dy: 0.01 }, band).dy).toBeCloseTo(0.01, 5);
    expect(clampMove(box, { dx: 0, dy: 0.3 }, band).dy).toBeCloseTo(0.025, 5);
    expect(clampMove(box, { dx: 0, dy: -0.8 }, band).dy).toBeCloseTo(-0.5, 5); // вверх — до края кадра
  });
  it("снизу то же самое: выше края полосы не поднимается", () => {
    const box = { x: 0.1, y: 0.75, w: 0.5, h: 0.1 };
    expect(clampMove(box, { dx: 0, dy: -0.3 }, band).dy).toBeCloseTo(0.7083 - 0.75, 3);
    expect(clampMove(box, { dx: 0, dy: 0.3 }, band).dy).toBeCloseTo(0.15, 5); // вниз — до края кадра
  });
  it("вбок можно свободно, но не за кадр; без полосы вертикаль не ограничена, кроме кадра", () => {
    const box = { x: 0.1, y: 0.5, w: 0.5, h: 0.1 };
    expect(clampMove(box, { dx: 0.2, dy: 0 }, band).dx).toBeCloseTo(0.2, 5);
    expect(clampMove(box, { dx: 0.9, dy: 0 }, band).dx).toBeCloseTo(0.4, 5);
    expect(clampMove(box, { dx: 0, dy: 0.1 }, null).dy).toBeCloseTo(0.1, 5);
  });
  it("плашка, которая уже стоит на полосе (её отметила проверка), может уйти с неё в любую сторону", () => {
    const box = { x: 0.1, y: 0.6, w: 0.5, h: 0.1 };
    expect(touchesBand(box, band)).toBe(true);
    expect(clampMove(box, { dx: 0, dy: 0.2 }, band).dy).toBeCloseTo(0.2, 5);
    expect(clampMove(box, { dx: 0, dy: -0.2 }, band).dy).toBeCloseTo(-0.2, 5);
  });
  it("без измеренной коробки сдвиг не ограничивается", () => {
    expect(clampMove(undefined, { dx: 0.3, dy: 0.3 }, band)).toEqual({ dx: 0.3, dy: 0.3 });
  });
});

describe("сдвиг доходит до правки ИИ и не теряется", () => {
  const plan: ClaudeMontagePlan = {
    summary: "s", cuts: [], captions: { top: 1300, uppercase: false, accentWords: [], fontSize: 72, hiddenRanges: [] },
    animations: [
      { name: "Price", startSec: 2, endSec: 5, fullscreen: false, left: 100, top: 400, width: 600, height: 200, props: {}, code: "x" },
      { name: "Full", startSec: 6, endSec: 8, fullscreen: true, left: 0, top: 0, width: 1080, height: 1920, props: {}, code: "x" },
    ],
  };
  const frame = { width: 1080, height: 1920 };
  it("для правки плашка идёт с тем местом, куда её передвинули; без размера кадра план не трогается", () => {
    const timing = moveAnim(projectFromClaude(base, plan), "Price", 0.1, 0.05).anims!.concat([]);
    const next = planWithTiming(plan, timing, frame);
    expect(next.animations[0]).toMatchObject({ left: 208, top: 496 });
    expect(planWithTiming(plan, timing).animations[0]).toMatchObject({ left: 100, top: 400 });
    expect(next.animations[1]).toMatchObject({ left: 0, top: 0 });
  });
  it("проект из плана не приносит ни шрифта, ни сдвига (их хранит только ручная правка)", () => {
    const a = projectFromClaude(base, plan).anims!;
    expect(a.some((x) => x.font || x.offset)).toBe(false);
  });
});

describe("документ: шрифт и сдвиг хранятся и проверяются", () => {
  const doc = (anim: object) => ({
    duration: 36, words: base.words, cards: base.cards, overlays: [], zooms: [], captionOff: [], style: base.style,
    anims: [{ name: "Price", label: "x", start: 2, end: 5, fullscreen: false, ...anim }],
  });
  it("встроенный шрифт и сдвиг проходят и не теряются", () => {
    const r = parseDoc(doc({ font: "Montserrat", offset: { x: 0.12, y: -0.04 } }));
    expect(r.ok).toBe(true);
    expect(MontageDocSchema.parse(doc({ font: "Montserrat", offset: { x: 0.12, y: -0.04 } })).anims![0]).toMatchObject({ font: "Montserrat", offset: { x: 0.12, y: -0.04 } });
  });
  it("шрифт не из приложения (Google, загруженный, выдуманный) и сдвиг за кадр не проходят", () => {
    expect(parseDoc(doc({ font: "Comic Sans MS" })).ok).toBe(false);
    expect(parseDoc(doc({ font: "u-cmwfbh8tq0001s9px26hn8rdb" })).ok).toBe(false);
    expect(parseDoc(doc({ font: 'x"; background:url(//evil)' })).ok).toBe(false);
    expect(parseDoc(doc({ offset: { x: 3, y: 0 } })).ok).toBe(false);
  });
});

describe("перетаскивание в истории", () => {
  it("весь жест — один шаг «Отменить»", () => {
    const h0 = historyOf(base);
    let h = h0;
    for (let i = 0; i < 20; i++) h = setLive(h, moveAnim(h.present, "Price", 0.005, 0));
    expect(h.past).toHaveLength(0);
    h = commitSince(h, h0.present);
    expect(h.past).toHaveLength(1);
    expect(h.present.anims![0].offset!.x).toBeCloseTo(0.1, 5);
    expect(undo(h).present.anims![0].offset).toBeUndefined();
  });
  it("жест без сдвига не оставляет шагов", () => {
    const h = historyOf(base);
    expect(commitSince(h, h.present)).toBe(h);
    expect(commit(h, base)).toBe(h);
  });
});

describe("добавление графики с шкалы", () => {
  it("те же виды, что в «+ Добавить»; финальной карточки нет (ролик не заканчивается карточкой)", () => {
    expect([...ADDABLE_KINDS]).toEqual(["hook", "price", "stat", "iconlabel", "list", "scene"]);
    expect(isAddableKind("endcard")).toBe(false);
    expect(isAddableKind("hook")).toBe(true);
  });
  it("плашка встаёт на указатель; в конце ролика сдвигается так, чтобы поместиться", () => {
    expect(newPlaque("iconlabel", 10, 36)).toMatchObject({ kind: "iconlabel", start: 10, end: 12.4, text: "Текст", x: 0.5, y: 0.4 });
    expect(newPlaque("hook", 3, 36)).toMatchObject({ x: 0.08, y: 0.1, text: "ЗАГОЛОВОК\nВторая строка" });
    expect(newPlaque("scene", 3, 36).end).toBe(7);
    const late = newPlaque("stat", 35.9, 36);
    expect(late.start).toBeCloseTo(34.5, 5);
    expect(late.end).toBeLessThanOrEqual(36);
    expect(newPlaque("stat", -2, 36).start).toBe(0);
  });
  it("попадает в проект через тот же addOverlay и получает свободный номер", () => {
    const p = addOverlay(addOverlay(base, newPlaque("stat", 4, 36)), newPlaque("price", 9, 36));
    expect(p.overlays.map((o) => o.id)).toEqual(["o0", "o1"]);
    expect(p.overlays.map((o) => o.kind)).toEqual(["stat", "price"]);
  });
});

describe("песочница анимаций", () => {
  const runtime = readFileSync(path.resolve(__dirname, "../public/montage-sandbox/runtime.js"), "utf8");
  it("сдвиг применяется к слою плашки в долях кадра — так же, как при выгрузке кадра для MP4", () => {
    expect(runtime).toContain("left: a.left + off.x * W, top: a.top + off.y * H");
    expect(runtime).toContain("a.font = x.font || null; a.offset = x.offset || null;");
  });
  it("шрифт плашки берётся из файлов приложения: ни ссылки на Google, ни подгрузки по имени", () => {
    expect(runtime).not.toContain("loadFamily");
    expect(runtime).toContain("el.closest('.font-ovr')");
    expect(runtime).toContain("faces-ready");
  });
  it("страница песочницы подключает новую версию скрипта", () => {
    const html = readFileSync(path.resolve(__dirname, "../public/montage-sandbox/index.html"), "utf8");
    expect(html).toContain("runtime.js?v=20261207p");
  });
});
