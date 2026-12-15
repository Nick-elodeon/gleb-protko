/**
 * «Расчёт смет»: the pure calculator against a real estimate of Tame.xlsx — sheet «Tāme (424)», position «Guļamistaba»
 * (rows 64–107): Yildiz 102 tulle + Blek 24 col 12 blackout, rails KS, brackets, two pleated blinds, montage `=H90*16+50`.
 */
import { describe, it, expect } from "vitest";
import { calcEstimate, autoQuantities, findItem, vatInside } from "@/lib/estimates/calc";
import { DEFAULT_RULES, mergeRules, zoneForPlace } from "@/lib/estimates/rules";
import { newBlock, newDoc, newExtra, newPosition, cloneDoc } from "@/lib/estimates/blank";
import { EstimateDoc, type CatalogItem } from "@/lib/estimates/types";

const cat = (kind: CatalogItem["kind"], code: string, price: number | null, cost: number | null = null): CatalogItem => ({ id: code, kind, code, name: code, unit: "m", price, cost, data: {} });
const CATALOG: CatalogItem[] = [cat("fabric", "Yildiz 102", 1600, 700), cat("fabric", "Blek 24", 5200, 2400), cat("fabric", "Blek", 3500), cat("tape", "1:2", 250, 90), cat("tape", "1:1.5", 250, 90)];

function sheet424() {
  const doc = newDoc({ number: "424", date: "2026-12-07", client: { name: "Aleksandrs", address: "Stelpes iela 2, Alderi", phone: "" } });
  const tulle = newBlock("tulle", { fabric: "Yildiz 102" });
  const bo = newBlock("blackout", { fabric: "Blek 24 col 12", tape: "1:1.5" });
  bo.fold = 1.5;
  bo.lines.work.price = 350;
  tulle.lines.work.price = 300;
  doc.positions = [newPosition({
    room: "Guļamistaba", productType: "Aizkari, žalūzijas", width: 3.38, height: 2.49, blocks: [tulle, bo],
    extras: [
      newExtra({ name: "Sliedes", variant: "KS, balts", unit: "m", price: 2000, auto: { base: "width", k: 2, add: 0 }, rail: true }),
      newExtra({ name: "Kronšteini", variant: "10cm, balts", qty: 7, price: 220 }),
      newExtra({ name: "Plisētas žalūzijas", variant: "Sona Bo graphite", qty: 1, price: 12300 }),
      newExtra({ name: "Plisētas žalūzijas", variant: "Sona Bo graphite", qty: 1, price: 11100 }),
    ],
    montage: { kind: "curtain", price: 15816 }, // =H90*16+50
  })];
  return doc;
}

describe("estimate calculator (sheet formulas)", () => {
  it("reproduces «Tāme (424)» Guļamistaba to the cent", () => {
    const r = calcEstimate(sheet424(), DEFAULT_RULES, CATALOG);
    const p = r.positions[0];
    const [t, b] = p.blocks;
    expect(t.lines.map((l) => l.qty)).toEqual([7, 18.98, 7.1, 51]); // H73..H76 (hooks whole: the sheet's 50.7 → 51)
    expect(t.lines.map((l) => l.total)).toEqual([11200, 5694, 1775, 306]);
    expect(t.total).toBe(18975); // K77 189.732 + 2 cents of the whole 51st hook
    expect(b.lines.map((l) => l.qty)).toEqual([5.4, 26.16, 5.5, 51]);
    expect(b.lines[0].price).toBe(5200); // «Blek 24 col 12» → catalog «Blek 24», not «Blek»
    expect(b.total).toBe(38917); // K85 389.152 + the whole hook
    expect(p.extras[0].qty).toBe(6.76); // =D83*2
    expect(p.extrasTotal).toBe(38460); // K95 384.6
    expect(p.montageAuto).toBe(10816); // rails 6.76 m × 16 €
    expect(p.montage).toBe(15816);
    expect(p.total).toBe(112168); // K65 1121.644 + whole hooks
    expect(t.vat).toBe(vatInside(18975, 21));
    expect(r.total).toBe(112168 + 2000); // + delivery Riga 20 €
  });

  it("summary: windows multiply, delivery zone, discount, PVN 21/121, prepayments", () => {
    const doc = sheet424();
    doc.positions[0].windows = 2;
    doc.delivery = { mode: "company", zone: "near", price: null, place: "Jūrmala" };
    doc.discount = 10;
    doc.payments[0].amount = 50000;
    const r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    expect(r.windows).toBe(2);
    expect(r.montage).toBe(15816 * 2);
    expect(r.total).toBe(112168 * 2 + 3000);
    expect(r.discount).toBe(Math.round(r.total * 0.1));
    expect(r.totalWithDiscount).toBe(r.total - r.discount);
    expect(r.vat).toBe(Math.round((r.totalWithDiscount * 21) / 121));
    expect(r.payments[0].balance).toBe(r.totalWithDiscount - 50000);
    expect(r.balance).toBe(r.totalWithDiscount - 50000);
  });

  it("automatic quantities follow the rules (tulle 2/2, blackout 4/3, roman m², hooks 15/m, tape +0.1)", () => {
    const p = { cornice: null, width: 2.4, height: 2.6 };
    // fabric = ceil_0.1(W×k + allowance): sheet 424 «=D83*2+0.24» = 7.0, «=D83*1.5+0.33» = 5.4 without typing
    expect(autoQuantities({ kind: "tulle", fold: null }, p, DEFAULT_RULES)).toMatchObject({ fabric: 5, work: 15.2, tape: 5.1, hooks: 36 });
    expect(autoQuantities({ kind: "blackout", fold: null }, p, DEFAULT_RULES)).toMatchObject({ fabric: 3.9, work: 22.1, tape: 4, hooks: 36 });
    // the cornice wins over the window width
    expect(autoQuantities({ kind: "tulle", fold: null }, { ...p, cornice: 2.6 }, DEFAULT_RULES)).toMatchObject({ fabric: 5.4, hooks: 39 });
    expect(autoQuantities({ kind: "roman", fold: null }, { cornice: null, width: 1.2, height: 1.5 }, DEFAULT_RULES)).toMatchObject({ fabric: 1.85, work: 1.8, tape: 0, hooks: 0 });
    const ceil = mergeRules({ hooksRound: "ceil" });
    expect(autoQuantities({ kind: "tulle", fold: null }, { cornice: 3.38, width: null, height: 2 }, ceil).hooks).toBe(51);
  });

  it("any number can be overridden by hand; line discount (ar atlaide)", () => {
    const doc = newDoc();
    const b = doc.positions[0].blocks[0];
    doc.positions[0].width = 2;
    doc.positions[0].height = 2.5;
    b.lines.fabric = { ...b.lines.fabric, name: "Yildiz 102", qty: 4.5, price: 1800, discount: 10 };
    const r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    const l = r.positions[0].blocks[0].lines[0];
    expect(l).toMatchObject({ qtyAuto: 4.2, qty: 4.5, qtyManual: true, priceAuto: 1600, price: 1800, priceManual: true, total: 8100 - 810 });
  });

  it("blinds montage 30 € fixed, warning under 25 €; montage off; client picks up", () => {
    const doc = newDoc();
    doc.positions = [newPosition({ productType: "Žalūzijas", blocks: [], extras: [newExtra({ name: "Koka žalūzija", qty: 1, price: 21400 })], montage: { kind: "blinds", price: null } })];
    let r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    expect(r.positions[0].montage).toBe(3000);
    doc.positions[0].montage.price = 2000;
    r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    expect(r.warnings.map((w) => w.code)).toContain("blinds_min");
    doc.montageMode = "without";
    doc.delivery.mode = "client";
    r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    expect(r.total).toBe(21400);
  });

  it("internal cost section: purchase prices → cost and margin", () => {
    const doc = sheet424();
    doc.positions[0].extras[0].cost = 900;
    doc.costOther = 1000;
    const r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    const fabric = r.cost.rows.filter((x) => x.key === "fabric");
    expect(fabric[0]).toMatchObject({ name: "Yildiz 102", qty: 7, unit: 700, total: 4900 });
    expect(r.cost.rows.find((x) => x.key === "hooks")?.unit).toBe(2);
    expect(r.cost.rows.find((x) => x.key === "rail")).toMatchObject({ qty: 6.76, unit: 900 });
    expect(r.cost.total).toBe(r.cost.rows.reduce((s, x) => s + x.total, 0));
    expect(r.cost.revenueNet).toBe(r.totalWithDiscount - r.delivery - vatInside(r.totalWithDiscount - r.delivery, 21));
    expect(r.cost.margin).toBe(r.cost.revenueNet - r.cost.total);
  });

  it("delivery zones by place name; catalog lookup; documents parse and clone", () => {
    expect(zoneForPlace("Юрмала")).toBe("near");
    expect(zoneForPlace("Jurmala, Dubulti")).toBe("near");
    expect(zoneForPlace("Pierīga")).toBe("near");
    expect(zoneForPlace("Rīga, Brīvības 1")).toBe("riga");
    expect(zoneForPlace("Valmiera")).toBeNull();
    expect(findItem(CATALOG, ["fabric"], "yildiz 102")?.price).toBe(1600);
    expect(findItem(CATALOG, ["fabric"], "Unknown")).toBeNull();
    const d = sheet424();
    expect(EstimateDoc.parse(JSON.parse(JSON.stringify(d)))).toEqual(d);
    const c = cloneDoc(d);
    expect(c.positions[0].id).not.toBe(d.positions[0].id);
    expect(calcEstimate(c, DEFAULT_RULES, CATALOG).total).toBe(calcEstimate(d, DEFAULT_RULES, CATALOG).total);
  });
});

describe("catalog seed (C-catalog + Tkalns)", () => {
  it("Peri Tull carries the steady 50 % line discount; aliases resolve; Tkalns sell = purchase × 2.42", async () => {
    const seed = (await import("@/lib/estimates/seed-catalog.json")).default as { items: { kind: CatalogItem["kind"]; code: string; name: string; unit: string; price: number | null; cost: number | null; data: Record<string, unknown> }[] };
    const cat2: CatalogItem[] = seed.items.map((i) => ({ id: i.code, ...i }));
    const doc = newDoc();
    doc.positions[0].width = 2; doc.positions[0].height = 2.5;
    doc.positions[0].blocks = [newBlock("tulle", { fabric: "Peri Tull" })];
    const l = calcEstimate(doc, DEFAULT_RULES, cat2).positions[0].blocks[0].lines[0];
    expect(l).toMatchObject({ price: 1500, discount: 50, discountManual: false });
    expect(l.total).toBe(Math.round(l.qty * 1500 / 2));
    expect(findItem(cat2, ["fabric"], "Blek 43 col 04")?.price).toBe(7200);
    expect(findItem(cat2, ["rail"], "Sliedes")?.price).toBe(2000);
    const kr = cat2.find((c) => c.kind === "tkalns" && /Kr 10/.test(c.name));
    expect(kr && kr.price).toBe(Math.round((kr!.cost ?? 0) * 2.42));
  });
});

describe("parse guards", () => {
  it("M5: windows, ratios, quantities and prices not said in the text go back to automatic and are listed to check", async () => {
    const { dropUnsupported } = await import("@/lib/estimates/parse");
    const out = { clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: null, discountPercent: null, notes: "",
      positions: [{ room: "Virtuve", productType: "curtains" as const, windows: 3, widthM: 2.4, heightM: 2.6, corniceM: null, cornice: false, note: "", toCheck: [], romanTape: null,
        blocks: [{ kind: "blackout" as const, fabric: "Blek 24", fold: 1.5, priceEur: null, rollWidthM: null }], extras: [{ name: "Koka žalūzija", variant: "", qty: 4, priceEur: 214 }] }] };
    const d = dropUnsupported(out, "кухня два окна 2.4 на 2.6, плотные Blek 24, деревянные жалюзи");
    expect(d.positions[0]).toMatchObject({ windows: 1, blocks: [{ fold: null }], extras: [{ qty: null, priceEur: null }] });
    expect(d.positions[0].toCheck).toEqual(expect.arrayContaining(["окон", "сборка", "цена", "кол-во"]));
    const ok = dropUnsupported({ ...out, positions: [{ ...out.positions[0], windows: 2 }] }, "три окна? нет, два окна 2.4 на 2.6 1:1.5, жалюзи 4 шт по 214");
    expect(ok.positions[0]).toMatchObject({ windows: 2, blocks: [{ fold: 1.5 }], extras: [{ qty: 4, priceEur: 214 }] });
  });
  it("L6 / M4: the simple parser cuts fabric names at the next instruction and finds a lower-case place", async () => {
    const { roughParse } = await import("@/lib/estimates/parse");
    const r = roughParse("кухня 2,4 на 2,6 тюль Yildiz плотные Blek 24 1:1.5 монтаж доставка в юрмалу");
    expect(r.positions[0].blocks.map((b) => b.fabric)).toEqual(["Yildiz", "Blek 24"]);
    expect(r.place).toBe("Jūrmala");
    expect(r.delivery).toBe(true);
    const v = roughParse("спальня 1,8 на 2,5 бархат Mv2213 монтаж доставка");
    expect(v.positions[0].blocks[0].fabric).toBe("Mv2213");
  });
});

describe("09.12 fixes", () => {
  it("purchase prices nobody entered are unknown: no invented work / tape rates, margin marked incomplete", () => {
    const doc = sheet424();
    const r = calcEstimate(doc, DEFAULT_RULES, [cat("fabric", "Yildiz 102", 1600, null), cat("fabric", "Blek 24", 5200, null), cat("tape", "1:2", 250, null)]);
    const work = r.cost.rows.filter((x) => x.key === "work");
    expect(work.length).toBeGreaterThan(0);
    expect(work.every((x) => x.unit === null && x.total === 0)).toBe(true);
    expect(r.cost.rows.filter((x) => x.key === "tape").every((x) => x.unit === null)).toBe(true);
    expect(r.cost.rows.find((x) => x.key === "hooks")?.unit).toBe(2); // the sheet's F86
    expect(r.cost.complete).toBe(false);
    expect(r.cost.missing).toEqual(expect.arrayContaining(["Darbs", "Lente", "Audums Yildiz 102"]));
    // a legacy snapshot / stored rules with the old invented rates read as unknown
    const legacy = mergeRules({ kinds: { tulle: { workCost: 150 } as never, roman: { workCost: 1400 } as never }, tapeCost: 90 });
    expect([legacy.kinds.tulle.workCost, legacy.kinds.roman.workCost, legacy.tapeCost]).toEqual([null, null, null]);
    expect(mergeRules({ kinds: { tulle: { workCost: 120 } as never } }).kinds.tulle.workCost).toBe(120);
    const snapDoc = sheet424();
    snapDoc.positions[0].blocks[0].lines.work.snap = { name: "", price: 300, cost: 150, discount: 0 };
    snapDoc.positions[0].blocks[0].lines.tape.snap = { name: snapDoc.positions[0].blocks[0].lines.tape.name, price: 250, cost: 90, discount: 0 };
    const rs = calcEstimate(snapDoc, DEFAULT_RULES, CATALOG);
    expect(rs.positions[0].blocks[0].lines.find((l) => l.key === "work")?.costUnit).toBeNull();
    expect(rs.positions[0].blocks[0].lines.find((l) => l.key === "tape")?.costUnit).toBeNull();
    // everything known → complete
    const full = sheet424();
    for (const b of full.positions[0].blocks) for (const k of ["fabric", "work", "tape"] as const) b.lines[k].cost = 100;
    for (const e of full.positions[0].extras) e.cost = 100;
    expect(calcEstimate(full, DEFAULT_RULES, CATALOG).cost.complete).toBe(true);
  });

  it("PDF words: rooms and product types typed in another language follow the PDF language; unknown stay as typed", async () => {
    const { wordIn, wordsIn } = await import("@/lib/estimates/words");
    expect(wordIn("Спальня", "lv")).toBe("Guļamistaba");
    expect(wordIn("кухня", "lv")).toBe("Virtuve");
    expect(wordIn("Гостиная", "lv")).toBe("Viesistaba");
    expect(wordIn("зал", "lv")).toBe("Viesistaba");
    expect(wordIn("Детская", "en")).toBe("Children's room");
    expect(wordIn("Прихожая", "lv")).toBe("Priekšnams");
    expect(wordIn("Столовая", "lv")).toBe("Ēdamistaba");
    expect(wordIn("Ванная", "lv")).toBe("Vannas istaba");
    expect(wordIn("Кабинет", "lv")).toBe("Kabinets");
    expect(wordIn("Virtuve", "ru")).toBe("Кухня");
    expect(wordIn("bērnu istaba", "ru")).toBe("Детская");
    expect(wordIn("Guļamistaba", "lv")).toBe("Guļamistaba");
    expect(wordIn("Мансарда у Ани", "lv")).toBe("Мансарда у Ани");
    expect(wordsIn("Aizkari, žalūzijas", "ru")).toBe("Шторы, Жалюзи");
    expect(wordsIn("Шторы", "lv")).toBe("Aizkari");
    expect(wordIn("Priekšapmaksa", "en")).toBe("Prepayment");
    // «Papildus pakalpojumi» names written by the smart fill read in the PDF language; codes in «Veids» stay
    expect(wordIn("Sliedes", "ru")).toBe("Рельсы");
    expect(wordIn("Kronšteini", "en")).toBe("Brackets");
    expect(wordIn("Paceļamā sistēma", "ru")).toBe("Подъёмный механизм");
    expect(wordIn("Kronšteini", "lv")).toBe("Kronšteini");
    expect(wordIn("KS, balts", "ru")).toBe("KS, balts");
    // the LV PDF of a Russian-typed estimate renders (words are translated inside)
    const { renderEstimatePdf, SHEET_COMPANY } = await import("@/lib/estimates/pdf");
    const doc = sheet424();
    doc.positions[0].room = "Спальня";
    doc.positions[0].productType = "Шторы";
    const buf = renderEstimatePdf(doc, calcEstimate(doc, DEFAULT_RULES, CATALOG), { company: SHEET_COMPANY, lang: "lv" });
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
