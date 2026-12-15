import { describe, expect, it } from "vitest";
import { applyTextFacts, dropUnsupported, EstimateParseOutput, roughParse, sewingFactsOf } from "@/lib/estimates/parse";
import { smartInputFromParse } from "@/lib/estimates/fill";
import { suggestLines, SMART_CATALOG_SEED, type CurtainItem, type SmartPosition } from "@/lib/estimates/smart";
import type { CatalogItem } from "@/lib/estimates/types";
import { evalFormula, renderFx } from "@/lib/estimates/formula";

const CATALOG = SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })) as CatalogItem[];

// Owner 15.12, смета №432: «Ты не слушаешь, что тебе говорят. Сказали, что будет горизонтальных швов 5. Он не учел ширину ткани
// 3.3 метра. Ты взял только пришив ленты, а там двойной подгиб будет, и тогда снизу получается еще 3 шва».
const T432 = "Два окна. Тюль шириной 330 см. Сборка в готовом виде 1:2.5. Ткань не переворачиваем. Низ: двойной подгиб 10 см. Горизонтальных швов — 5.";

/** The parsed item on the two windows the person measured (2.08×3.27, 2.93×3.27), fabric set later to Telamor Golovin. */
function run432() {
  const input = smartInputFromParse(roughParse(T432));
  const item = { ...(input.positions[0].items[0] as CurtainItem), fabric: "Telamor Golovin" };
  const pos = (w: number): SmartPosition => ({ ...input.positions[0], windows: 1, openings: [{ width: w, height: 3.27 }], items: [item] });
  return { input, item, r: suggestLines({ positions: [pos(2.08), pos(2.93)] }, CATALOG) };
}

describe("смета №432: всё сказанное о пошиве идёт в расчёт (ширина ткани, крой, швы, двойной подгиб)", () => {
  it("the parser puts every fact on the tulle item, nothing only in a note", () => {
    const p = roughParse(T432).positions;
    expect(p.length).toBe(1);
    expect(p[0].windows).toBe(2);
    expect(p[0].blocks[0]).toMatchObject({ kind: "tulle", fold: 2.5, rollWidthM: 3.3, cut: "height", passes: 5, hemM: 0.1 });
    expect(p[0].unread ?? []).toEqual([]);
    const { item } = run432();
    expect(item).toMatchObject({ role: "tulle", ratio: 2.5, rollWidth: 3.3, cut: "height", passes: 5, hem: 0.1 });
  });

  it("window 1 (2.08×3.27): 2 drops of 3.3; Lenta 6.6; Darbs 3.27 × 4 + 6.6 × 5 = 46.08; Audums (3.27 + 0.1 + 2 × 0.1) × 2", () => {
    const l = run432().r.positions[0].lines;
    const fab = l.find((x) => x.kind === "fabric")!, work = l.find((x) => x.kind === "work")!, tape = l.find((x) => x.kind === "tape")!;
    expect(renderFx(tape.fx!)).toBe("2 × 3.3");
    expect(tape.qty).toBe(6.6);
    expect(renderFx(work.fx!)).toBe("3.27 × 4 + 6.6 × 5");
    expect(work.qty).toBe(46.08);
    expect(evalFormula(renderFx(work.fx!))).toBe(46.08);
    expect(work.why).toContain("5 горизонтальных швов: лента 2 + двойной подгиб снизу 3");
    expect(renderFx(fab.fx!)).toBe("(3.27 + 0.1 + 2 × 0.1) × 2");
    expect(fab.qty).toBe(7.14);
    expect(fab.why).toContain("ширина ткани 3.3 м");
    expect(fab.why).toContain("верх 0.1 + двойной подгиб снизу 2 × 0.1");
  });

  it("window 2 (2.93×3.27): 3 drops; Lenta 9.9; Darbs 3.27 × 6 + 9.9 × 5 = 69.12; Audums (3.27 + 0.3) × 3 = 10.71", () => {
    const { r } = run432();
    const l = r.positions[1].lines;
    expect(renderFx(l.find((x) => x.kind === "tape")!.fx!)).toBe("3 × 3.3");
    expect(l.find((x) => x.kind === "tape")!.qty).toBe(9.9);
    const work = l.find((x) => x.kind === "work")!;
    expect(renderFx(work.fx!)).toBe("3.27 × 6 + 9.9 × 5");
    expect(work.qty).toBe(69.12);
    expect(l.find((x) => x.kind === "fabric")!.qty).toBe(10.71);
    expect(renderFx(l.find((x) => x.kind === "fabric")!.fx!)).toBe("(3.27 + 0.1 + 2 × 0.1) × 3");
    // nothing asked about what was said (the cut, «к какому окну»), no «unread» question
    expect(r.assumptions.map((a) => a.key)).not.toContain("cut");
    expect(r.assumptions.map((a) => a.key)).not.toContain("unread");
  });

  it("a double hem without stated seams → 5 (tape 2 + hem 3); stated seams win; no hem → the tulle default 2", () => {
    const w = (text: string) => {
      const input = smartInputFromParse(roughParse(text));
      return suggestLines({ positions: [{ ...input.positions[0], openings: [{ width: 2.08, height: 3.27 }] }] }, CATALOG).positions[0].lines.find((x) => x.kind === "work")!;
    };
    expect(w("тюль шириной 330 см, низ двойной подгиб 10 см").fx?.v.p).toBe(5);
    expect(w("тюль шириной 330 см, горизонтальных швов 4, двойной подгиб 10 см").fx?.v.p).toBe(4);
    expect(w("тюль шириной 330 см, горизонтальных швов 4, двойной подгиб 10 см").why).toContain("4 горизонтальных швов — как сказано");
    expect(w("тюль шириной 330 см").fx?.v.p).toBe(2);
    expect(w("тюль, 5 горизонтальных швов").fx?.v.p).toBe(5);
  });

  it("the said fabric width turns the cut test: «ширина ткани 3.3» holds a 3.0 m curtain railroaded; «не переворачиваем» keeps drops", () => {
    const input = smartInputFromParse(roughParse("тюль Telamor, ширина ткани 3.3"));
    const r = suggestLines({ positions: [{ ...input.positions[0], openings: [{ width: 2, height: 3.0 }] }] }, CATALOG);
    expect(r.positions[0].lines.find((x) => x.kind === "fabric")?.fx?.t).toContain("{W} × {k}");
    const r2 = suggestLines({ positions: [{ ...smartInputFromParse(roughParse("тюль Telamor, ширина ткани 3.3, ткань не переворачиваем")).positions[0], openings: [{ width: 2, height: 3.0 }] }] }, CATALOG);
    expect(r2.positions[0].lines.find((x) => x.kind === "fabric")?.fx?.t).toBe("({H} + {d}) × {n}");
  });

  it.each([
    ["Тюль шириной 330 см", { key: "roll", value: 3.3, kind: "tulle" }],
    ["ширина ткани 3.3 м", { key: "roll", value: 3.3, kind: null }],
    ["рулон 280", { key: "roll", value: 2.8 }],
    ["auduma platums 330", { key: "roll", value: 3.3 }],
    ["ткань не переворачиваем", { key: "cut", value: "height" }],
    ["не поворачивать", { key: "cut", value: "height" }],
    ["кроим по высоте", { key: "cut", value: "height" }],
    ["ткань переворачиваем", { key: "cut", value: "width" }],
    ["горизонтальных швов — 5", { key: "passes", value: 5 }],
    ["пять горизонтальных швов", { key: "passes", value: 5 }],
    ["Низ: двойной подгиб 10 см", { key: "hem", value: 0.1 }],
    ["подгиб двойной 8", { key: "hem", value: 0.08 }],
  ])("facts: «%s»", (text, want) => {
    expect(sewingFactsOf(text)).toEqual([expect.objectContaining(want)]);
  });

  it("the AI path: facts the model left in a note are applied from the text; «к какому окну?» about the width is dropped", () => {
    const out = EstimateParseOutput.parse({ positions: [{ productType: "curtains", windows: 2, blocks: [{ kind: "tulle", fabric: "", fold: 2.5 }],
      note: "Ткань не переворачиваем; низ: двойной подгиб 10 см; горизонтальных швов - 5", toCheck: ["Тюль 330 см — к какому окну?"] }] });
    const fixed = applyTextFacts(T432, dropUnsupported(out, T432));
    expect(fixed.positions[0].blocks[0]).toMatchObject({ rollWidthM: 3.3, cut: "height", passes: 5, hemM: 0.1 });
    expect(fixed.positions[0].toCheck).toEqual([]);
    // a model value not in the text is dropped
    const bad = dropUnsupported(EstimateParseOutput.parse({ positions: [{ blocks: [{ kind: "tulle", passes: 7, hemM: 0.15 }] }] }), T432);
    expect(bad.positions[0].blocks[0]).toMatchObject({ passes: null, hemM: null });
  });

  it("guard: a stated fact no fabric can take becomes a question («unread»), never a silent note", () => {
    const out = applyTextFacts("кухня 2.4×2.6 деревянные жалюзи, горизонтальных швов 5", roughParse("кухня 2.4×2.6 деревянные жалюзи"));
    expect(out.positions[0].unread).toEqual(["горизонтальных швов 5"]);
    const r = suggestLines(smartInputFromParse(out), CATALOG);
    expect(r.assumptions.find((a) => a.key === "unread")?.text).toContain("«горизонтальных швов 5»");
    // two kinds and a width without a fabric name: ambiguous → asked
    const two = applyTextFacts("тюль и плотные, ширина ткани 3.3", roughParse("кухня 2×2.5 тюль и плотные Blek"));
    expect(two.positions[0].unread).toEqual(["ширина ткани 3.3"]);
  });
});

// The owner, 15.12: «the fix is about understanding requests in general». Every phrasing, RU and LV, every fabric kind.
describe("sewing facts in many phrasings (RU / LV), tulle and dense", () => {
  it.each([
    ["ширина ткани 280", { key: "roll", value: 2.8 }],
    ["тюль 3,2 м шириной", { key: "roll", value: 3.2, kind: "tulle" }],
    ["auduma platums 300 cm", { key: "roll", value: 3 }],
    ["audums 280 cm platumā", { key: "roll", value: 2.8 }],
    ["плотные Blek шириной 2.95", { key: "roll", value: 2.95, kind: "blackout" }],
    ["ткань не поворачиваем", { key: "cut", value: "height" }],
    ["audumu nepagriezt", { key: "cut", value: "height" }],
    ["тюль переворачиваем", { key: "cut", value: "width", kind: "tulle" }],
    ["audumu pagriezt", { key: "cut", value: "width" }],
    ["5 швов по горизонтали", { key: "passes", value: 5 }],
    ["швов по горизонтали — 4", { key: "passes", value: 4 }],
    ["šuves 5", { key: "passes", value: 5 }],
    ["5 horizontālās šuves", { key: "passes", value: 5 }],
    ["двойной подгиб 10см", { key: "hem", value: 0.1 }],
    ["низ подгиб 8 см", { key: "hem", value: 0.08 }],
    ["dubultā apmale", { key: "hem", value: 0.1 }],
    ["apakšmala 12 cm", { key: "hem", value: 0.12 }],
  ])("«%s»", (text, want) => {
    expect(sewingFactsOf(text)).toEqual([expect.objectContaining(want)]);
  });

  it.each(["окно шириной 2.4", "плотные на окно шириной 2.4", "кухня, окно 2.4 шириной и 2.6 высотой, тюль", "лента по бокам, шов 2"])("not a sewing fact: «%s»", (text) => {
    expect(sewingFactsOf(text)).toEqual([]);
  });

  it("blackout (BO) curtain: «плотные Blek 24, ширина ткани 2.8, не переворачиваем, двойной подгиб 10 см» → drops of 2.8, 5 seams, top + hem", () => {
    const input = smartInputFromParse(roughParse("плотные Blek 24 на ленте 1:2, ширина ткани 2.8, не переворачиваем, двойной подгиб 10 см"));
    expect(input.positions[0].items[0]).toMatchObject({ type: "curtain", role: "blackout", rollWidth: 2.8, cut: "height", hem: 0.1 });
    const l = suggestLines({ positions: [{ ...input.positions[0], openings: [{ width: 2.4, height: 2.6 }] }] }, CATALOG).positions[0].lines;
    // 2.4 × 2 = 4.8 / 2.8 → 2 drops (a pair: 4 edges)
    expect(renderFx(l.find((x) => x.kind === "tape")!.fx!)).toBe("2 × 2.8");
    expect(renderFx(l.find((x) => x.kind === "work")!.fx!)).toBe("2.6 × 4 + 5.6 × 5");
    expect(l.find((x) => x.kind === "work")!.why).toContain("5 горизонтальных швов: лента 2 + двойной подгиб снизу 3");
    expect(renderFx(l.find((x) => x.kind === "fabric")!.fx!)).toBe("(2.6 + 0.1 + 2 × 0.1) × 2");
  });

  it("LV: «aizkari, auduma platums 300 cm, nepagriezt, 5 horizontālās šuves» → the same facts on the item", () => {
    const facts = sewingFactsOf("aizkari, auduma platums 300 cm, nepagriezt, 5 horizontālās šuves, dubultā apmale 10 cm");
    expect(facts.map((f) => [f.key, f.value])).toEqual([["roll", 3], ["cut", "height"], ["passes", 5], ["hem", 0.1]]);
  });
});

/**
 * The guard as a property: any sewing / size / fabric fact the parser recognises must change the numbers or become a question.
 * A note holding a parsed fact while the calculation ignores it fails this test.
 */
describe("guard: a recognised fact changes the numbers or is asked — never only a note", () => {
  const BASES = ["тюль Telamor на ленте 1:2", "плотные Blek 24 на ленте 1:2", "портьеры бархат на ленте 1:2", "деревянные жалюзи", "римская штора Dessi 12"];
  const FACTS = ["ширина ткани 3.3", "тюль 3,2 м шириной", "ткань не переворачиваем", "ткань переворачиваем", "горизонтальных швов 5", "двойной подгиб 10 см", "низ подгиб 8 см", "šuves 4"];
  const sig = (r: ReturnType<typeof suggestLines>) => JSON.stringify(r.positions[0].lines.map((l) => [l.kind, l.qty, l.fx ? renderFx(l.fx) : ""]));
  const calcOf = (text: string) => {
    const input = smartInputFromParse(roughParse(text));
    // a size the facts can matter at: tall enough that the cut and the drops show
    const pos = { ...input.positions[0], openings: [{ width: 2.5, height: 3.05 }] };
    return { input, r: suggestLines({ positions: [pos] }, CATALOG) };
  };
  for (const base of BASES) for (const fact of FACTS) {
    it(`«${base}» + «${fact}»`, () => {
      const plain = calcOf(base).r;
      const { r, input } = calcOf(`${base}, ${fact}`);
      const changed = sig(r) !== sig(plain);
      const asked = r.assumptions.some((a) => a.key === "unread" && a.text.includes(fact.split(" ")[0]));
      // the cut said as the one the model would have taken anyway changes nothing: it must at least be on the item
      const onItem = input.positions[0].items.some((i) => i.type === "curtain" && (i.cut !== undefined || i.passes !== undefined || i.hem !== undefined || i.rollWidth !== undefined))
        || input.positions[0].items.some((i) => i.type === "roman" && i.rollWidth !== undefined);
      expect(changed || asked || onItem, `«${fact}» on «${base}»: neither used nor asked`).toBe(true);
      // and when nothing took it, it is asked
      if (!changed && !onItem) expect(asked).toBe(true);
    });
  }

  it("the model's note with facts (AI path) never stays the only place they live", () => {
    const note = "ширина ткани 2.8; не переворачиваем; горизонтальных швов 5; двойной подгиб 10 см";
    const out = EstimateParseOutput.parse({ positions: [{ productType: "curtains", widthM: 2.4, heightM: 2.6, blocks: [{ kind: "blackout", fabric: "Blek 24", fold: 2 }], note }] });
    const fixed = applyTextFacts(`кухня 2.4×2.6 плотные Blek 24 1:2, ${note}`, out);
    const facts = sewingFactsOf(fixed.positions[0].note);
    expect(facts.length).toBe(4);
    const item = smartInputFromParse(fixed).positions[0].items[0] as CurtainItem;
    for (const f of facts) {
      const used = f.key === "roll" ? item.rollWidth === f.value : f.key === "cut" ? item.cut === f.value : f.key === "passes" ? item.passes === f.value : item.hem === f.value;
      expect(used || (fixed.positions[0].unread ?? []).includes(f.said), `${f.key} «${f.said}» only in the note`).toBe(true);
    }
  });
});
