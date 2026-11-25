/** Монтаж через Claude (перенос из Social Assist): план → проект редактора, титры без знаков, титры не под анимацией, проверка документа. */
import { describe, expect, it } from "vitest";
import type { MontageProject } from "@/lib/montage/types";
import { animLabel, layoutProblems, mergeRevision, planWithTiming, projectFromClaude, type ClaudeMontagePlan } from "@/lib/montage/claude/plan";
import { stripPunct } from "@/lib/montage/captions";
import { coveredByAnim } from "@/lib/montage/compose";
import { bandIssues, withBoxes, stillTimes } from "@/app/(app)/content/video/[id]/claude-montage";
import { parseDoc, MontageDocSchema } from "@/lib/video-editor/doc";

const look = { id: "default", name: "D", sizePct: 6, weight: 800, upper: false, lineHeight: 1.1, color: "#fff", accent: "#ff0", align: "center" as const, y: 0.7, x: 0.5, maxWidthPct: 80, maxLines: 2, wordMode: "static" as const, enter: "none" as const, exit: "none" as const };
const base: MontageProject = {
  duration: 36,
  words: [{ id: 0, text: "Идеальная", start: 0, end: 0.5 }, { id: 1, text: "форма,", start: 0.5, end: 1 }, { id: 2, text: "люменов", start: 4, end: 4.5 }],
  cards: [{ id: "c0", from: 0, to: 2, start: 0, end: 4.5 }],
  overlays: [{ id: "o0", kind: "hook", start: 0, end: 2, x: 0.5, y: 0.2, text: "ИДЕАЛЬНАЯ ФОРМА" }],
  zooms: [{ start: 1, end: 2, scale: 1.03 }],
  captionOff: [],
  style: { id: "t", name: "T", fontFamily: "sans-serif", palette: { accent: "#0f0", dark: "#000", light: "#fff", text: "#fff" }, looks: { default: look }, defaultLook: "default", group: { kind: "word" }, rules: [], minGap: 1, maxPerMinute: 4, emphasis: { numbers: false, terms: [] } },
};
const anim = (name: string, startSec: number, endSec: number, fullscreen: boolean, extra: object = {}) => ({ name, startSec, endSec, fullscreen, left: 0, top: 0, width: 1080, height: 1920, props: {}, code: "function Component(){return null}", ...extra });
const plan: ClaudeMontagePlan = {
  summary: "s",
  cuts: [{ startSec: 10, endSec: 10.6, reason: "pause" }],
  captions: { top: 1300, uppercase: true, accentWords: ["люменов"], fontSize: 72, hiddenRanges: [{ startSec: 0, endSec: 1.2, reason: "вшитый текст" }, { startSec: 33, endSec: 36, reason: "адрес" }] },
  animations: [
    anim("Lumens", 3.4, 6, true, { title: "5488 люменов" }),
    anim("PriceFrom", 22.9, 26, false, { props: { color: "#FAB712", label: "от 16 €" } }),
    anim("LimitedStock", 33.2, 38, false),
  ],
};

describe("план Claude в проекте редактора", () => {
  it("анимации на шкале, титры бренда остаются и прячутся под вшитым текстом и полноэкранными вставками, плашки по правилам уходят", () => {
    const p = projectFromClaude(base, plan);
    expect(p.overlays).toEqual([]);
    expect(p.zooms).toEqual([]);
    expect(p.style.noPunctuation).toBe(true);
    expect(p.cards).toBe(base.cards);
    expect(p.anims).toEqual([
      { name: "Lumens", label: "5488 люменов", start: 3.4, end: 6, fullscreen: true, props: {} },
      { name: "PriceFrom", label: "от 16 €", start: 22.9, end: 26, fullscreen: false, props: { color: "#FAB712", label: "от 16 €" } },
      { name: "LimitedStock", label: "LimitedStock", start: 33.2, end: 36, fullscreen: false, props: {} },
    ]);
    expect(p.captionOff).toEqual([{ start: 0, end: 1.2 }, { start: 3.4, end: 6 }, { start: 33, end: 36 }]);
    expect(p.cuts).toEqual([{ id: "claude-0", start: 10, end: 10.6 }]);
    expect(p.words.find((w) => w.text === "люменов")?.emphasis).toBe(true);
    expect(p.words.find((w) => w.text === "форма,")?.emphasis).toBeUndefined();
  });

  it("время и правки с шкалы уходят обратно в план; удалённые анимации выпадают", () => {
    const p = projectFromClaude(base, plan);
    const timing = p.anims!.filter((a) => a.name !== "LimitedStock").map((a) => a.name === "Lumens" ? { ...a, start: 3, end: 5 } : a.name === "PriceFrom" ? { ...a, props: { ...a.props, label: "no 12,95 €" } } : a);
    const next = planWithTiming(plan, timing);
    expect(next.animations.map((a) => [a.name, a.startSec, a.endSec])).toEqual([["Lumens", 3, 5], ["PriceFrom", 22.9, 26]]);
    expect(next.animations[1].props.label).toBe("no 12,95 €");
    expect(planWithTiming(plan, undefined)).toBe(plan);
  });

  it("титры без знаков препинания, числа и слова через дефис целы", () => {
    expect(["форма,", "Латвии!", "«5500»", "16,95", "2.5", "светло-серый", "—", "это…", "конец."].map(stripPunct)).toEqual(["форма", "Латвии", "5500", "16,95", "2.5", "светло-серый", "", "это", "конец"]);
  });

  it("подпись на шкале: название, потом текст из props, но не цвет", () => {
    expect(animLabel({ name: "X", props: { c: "#fff", t: "  три  года " } })).toBe("три года");
    expect(animLabel({ name: "X", props: { n: 5488 } })).toBe("X");
  });

  it("правка Claude меняет анимации по имени; раскладка проверяется", () => {
    const p2: ClaudeMontagePlan = { ...plan, animations: [{ ...anim("A", 0, 1, false), left: 140, top: 240, width: 800, height: 300 }, anim("B", 2, 3, true)] };
    expect(layoutProblems(p2, { width: 1080, height: 1920 })).toEqual([]);
    const next = mergeRevision(p2, { summary: "n", cuts: [], captions: { ...p2.captions }, changed: [{ name: "A", startSec: 0, endSec: 1, fullscreen: false, left: 0, top: 1250, width: 500, height: 200, propsJson: "{}", code: "z" }], removeNames: ["B"] });
    expect(next.animations.map((a) => a.code)).toEqual(["z"]);
    expect(layoutProblems(next, { width: 1080, height: 1920 })[0].problems.length).toBeGreaterThanOrEqual(3);
  });
});

describe("полоса титров и анимации", () => {
  const video = { width: 1080, height: 1920, fps: 30, duration: 36 };
  it("плашка, которая заходит на полосу титров, попадает в замечания; полноэкранные и плашки выше — нет", () => {
    const boxed = withBoxes(plan, { PriceFrom: { x: 0.1, y: 0.6, w: 0.8, h: 0.1 }, LimitedStock: { x: 0.1, y: 0.1, w: 0.8, h: 0.1 } }, video);
    expect(boxed.animations.find((a) => a.name === "Lumens")!.box).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(bandIssues(boxed, { top: 1197, height: 160 }, video).map((i) => i.name)).toEqual(["PriceFrom"]);
  });

  it("титр не рисуется, пока на его месте анимация или идёт полноэкранная", () => {
    const fake = { measureText: (t: string) => ({ width: t.length * 30 }), font: "" } as unknown as CanvasRenderingContext2D;
    const card = base.cards[0];
    const p = { ...base, anims: [
      { name: "full", label: "f", start: 0, end: 1, fullscreen: true },
      { name: "over", label: "o", start: 2, end: 3, fullscreen: false, box: { x: 0.1, y: 0.65, w: 0.8, h: 0.1 } },
      { name: "top", label: "t", start: 4, end: 5, fullscreen: false, box: { x: 0.1, y: 0.1, w: 0.8, h: 0.1 } },
    ] };
    expect(coveredByAnim(fake, 1080, 1920, 0.5, p, card)).toBe(true);
    expect(coveredByAnim(fake, 1080, 1920, 2.5, p, card)).toBe(true);
    expect(coveredByAnim(fake, 1080, 1920, 4.5, p, card)).toBe(false);
    expect(coveredByAnim(fake, 1080, 1920, 6, p, card)).toBe(false);
  });

  it("стоп-кадры: не больше 32, плотнее в начале и в конце", () => {
    const t = stillTimes(40);
    expect(t.length).toBeLessThanOrEqual(32);
    expect(t[0]).toBe(0.2);
    expect(t.at(-1)).toBe(39.7);
  });
});

describe("документ монтажа с планом Claude", () => {
  const doc = {
    duration: 36, words: base.words, cards: base.cards, overlays: [], zooms: [], captionOff: [], style: { ...base.style, noPunctuation: true },
    anims: [{ name: "Lumens", label: "5488", start: 3.4, end: 6, fullscreen: true, props: { n: 5488 } }],
    claude: { ...plan, animations: plan.animations.map((a) => ({ ...a, js: "function Component(){return null}" })) },
  };
  it("сохраняется и проверяется", () => {
    const r = parseDoc(doc);
    expect(r.ok).toBe(true);
    expect(MontageDocSchema.parse(doc).claude?.animations).toHaveLength(3);
  });
  it("анимация за пределами ролика не проходит", () => {
    const r = parseDoc({ ...doc, anims: [{ ...doc.anims[0], end: 60 }] });
    expect(r.ok).toBe(false);
  });
});
