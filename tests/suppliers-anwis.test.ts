/**
 * ANWIS (third supplier, price list 2/2026 extracted from the PDF): extraction sanity with values read off the rendered pages
 * (pp. 39, 71, 109, 139, 209, 227, 274 checked by eye 15.12), the price list rule «next listed size» (510 × 1290 → 600 × 1300),
 * fabric → price group, extras, not produced / above the largest size, the owner's formula (100 € × 0.7 × 1.7 = 119 €; transport
 * 15 € once per estimate as a fee line) and the dialog's view. Pure: no network, no DB.
 */
import { describe, it, expect } from "vitest";
import {
  anwisList, anwisListPrice, anwisProducts, anwisView, cellAt, extrasOf, groupOfFabric, productKey, roundUpIndex, type AnwisSection,
} from "@/lib/suppliers/anwis/pricelist";
import { ANWIS_FEE_NAME, anwisFx, anwisPurchase, anwisRulesOf, anwisSell, syncAnwisTransport } from "@/lib/suppliers/anwis/formula";
import { nextEditionUrl } from "@/lib/suppliers/anwis/check";
import { renderFx } from "@/lib/estimates/formula";
import { DEFAULT_RULES, mergeRules } from "@/lib/estimates/rules";

const L = anwisList();
const sec = (name: string): AnwisSection => {
  const s = L.sections.find((x) => x.name.startsWith(name));
  if (!s) throw new Error(`no section ${name}`);
  return s;
};
/** Price-list cell (EUR) of a section at a listed size. */
const at = (name: string, group: string, w: number, h: number, variant = 0) => cellAt(sec(name).variants[variant].groups[group], w, h);

describe("extraction (price list 2/2026)", () => {
  it("edition, date, size of the data", () => {
    expect(L.edition).toBe("2/2026");
    expect(L.validFrom).toBe("2026-06-29");
    expect(L.pdf.pages).toBe(443);
    const priced = L.sections.filter((s) => s.variants.length);
    expect(priced.length).toBeGreaterThanOrEqual(85);
    expect(priced.reduce((a, s) => a + s.variants.reduce((b, v) => b + Object.keys(v.groups).length, 0), 0)).toBeGreaterThanOrEqual(450);
    expect(Object.keys(L.collections).sort()).toEqual(["gemi", "impresja", "pleated", "pleated-xl", "roller", "roman", "vertical"]);
    expect(Object.keys(L.collections.roller.groups).length).toBeGreaterThan(500);
    expect(Object.keys(L.collections.pleated.groups).length).toBeGreaterThan(600);
    expect(anwisProducts().length).toBe(priced.length);
  });

  it("every matrix is consistent: rows × columns, sizes ascending", () => {
    for (const s of L.sections) for (const v of s.variants) for (const m of Object.values(v.groups)) {
      expect(m.grid.length).toBe(m.hs.length);
      for (const row of m.grid) expect(row.length).toBe(m.ws.length);
      expect([...m.ws].sort((a, b) => a - b)).toEqual(m.ws);
      expect([...m.hs].sort((a, b) => a - b)).toEqual(m.hs);
    }
  });

  it("values read off the pages by eye", () => {
    // p. 39 — 50 mm aluminium C+T (groups 0/1/2)
    expect(at("50 mm horizontal aluminium blind – C+T", "0", 500, 300)).toBe(45);
    expect(at("50 mm horizontal aluminium blind – C+T", "1", 700, 1500)).toBe(88);
    expect(at("50 mm horizontal aluminium blind – C+T", "2", 1000, 3800)).toBe(248);
    // p. 71 — 50 mm wooden C+T (N / M / MF / C)
    expect(at("50 mm horizontal wooden blind – C+T", "N", 500, 300)).toBe(52);
    expect(at("50 mm horizontal wooden blind – C+T", "MF", 700, 300)).toBe(66);
    expect(at("50 mm horizontal wooden blind – C+T", "C", 600, 300)).toBe(111);
    // p. 109 — 50 mm bamboo C+T (one price)
    expect(at("50 mm horizontal bamboo blind – C+T", "", 1000, 2700)).toBe(209);
    // p. 139 — RM 45 (A/M … E)
    expect(at("RM 45 / RM 45+ roller blind", "A/M", 300, 1000)).toBe(33);
    expect(at("RM 45 / RM 45+ roller blind", "E", 400, 1000)).toBe(56);
    // p. 209 — RM 32 Impresja (1 … 4)
    expect(at("RM 32 Impresja roller blind", "1", 300, 300)).toBe(40);
    expect(at("RM 32 Impresja roller blind", "4", 400, 300)).toBe(51);
    // p. 227 — EVIE EV (0 … 7)
    expect(at("Pleated blind – EVIE – EV (ET, ER)", "0", 300, 300)).toBe(21);
    expect(at("Pleated blind – EVIE – EV (ET, ER)", "7", 600, 300)).toBe(57);
    // p. 274 — COSIFLOR VS1, VS3, VS3SD (0 … 7)
    expect(at("Pleated blind – COSIFLOR pleated blind - System VS1", "0", 500, 800)).toBe(56);
    expect(at("Pleated blind – COSIFLOR pleated blind - System VS1", "3", 600, 900)).toBe(84);
    expect(at("Pleated blind – COSIFLOR pleated blind - System VS1", "7", 700, 800)).toBe(139);
  });

  it("tables split over pages are one matrix (50 mm aluminium C+T: 0.5–3.3 m wide, pp. 39–43)", () => {
    const m = sec("50 mm horizontal aluminium blind – C+T").variants[0].groups["0"];
    expect(m.ws[0]).toBe(500);
    expect(m.ws[m.ws.length - 1]).toBe(3300);
    expect(m.hs[m.hs.length - 1]).toBe(3800);
  });
});

describe("price: the next listed size, groups, extras", () => {
  const key = productKey(sec("50 mm horizontal aluminium blind – C+T"));

  it("510 × 1290 mm is charged as 600 × 1300 mm (price list rule 6)", () => {
    expect(roundUpIndex([500, 600, 700], 510)).toBe(1);
    expect(roundUpIndex([500, 600, 700], 500)).toBe(0);
    const a = anwisListPrice(key, { fabric: "g:0" }, 510, 1290);
    expect(a.allowed).toBe(true);
    expect(a.charged).toEqual({ w: 600, h: 1300 });
    expect(a.list).toBe(6700); // p. 39: 1,3 m × 0,6 m, group 0 = 67 €
    expect(anwisListPrice(key, { fabric: "g:0" }, 600, 1300).list).toBe(6700);
    expect(anwisListPrice(key, { fabric: "g:0" }, 601, 1300).charged).toEqual({ w: 700, h: 1300 });
  });

  it("above the largest size → not allowed; unknown product / group → not allowed", () => {
    expect(anwisListPrice(key, { fabric: "g:0" }, 3400, 1000)).toMatchObject({ allowed: false, why: "above" });
    expect(anwisListPrice(key, { fabric: "g:0" }, 1000, 3900)).toMatchObject({ allowed: false, why: "above" });
    expect(anwisListPrice(key, { fabric: "g:9" }, 1000, 1000)).toMatchObject({ allowed: false, why: "group" });
    expect(anwisListPrice("a-nope", {}, 1000, 1000)).toMatchObject({ allowed: false, why: "unknown" });
  });

  it("an empty cell is «not produced»", () => {
    const m = { ws: [500, 600], hs: [300, 400], grid: [[10, null], [12, 14]] };
    expect(cellAt(m, 550, 300)).toBeNull();
    expect(cellAt(m, 550, 350)).toBe(14);
    expect(cellAt(m, 700, 300)).toBeUndefined();
  });

  it("a fabric code resolves to its price group (roller collection «as of 04.2026»)", () => {
    const rm = sec("RM 45 / RM 45+ roller blind");
    expect(groupOfFabric(rm, "A300")).toBe("A/M");
    expect(groupOfFabric(rm, "a300*")).toBe("A/M");
    expect(groupOfFabric(rm, "ZZ999")).toBeNull();
    const byFabric = anwisListPrice(productKey(rm), { fabric: "f:A300" }, 300, 1000);
    expect(byFabric).toMatchObject({ allowed: true, group: "A/M", list: 3300 });
    // the slat colour table printed on the product's own pages (JUUN: 2001 → group 0, 2110 → 2)
    const juun = sec("JUUN 25 mm");
    expect(groupOfFabric(juun, "2001")).toBe("0");
    expect(groupOfFabric(juun, "2110")).toBe("2");
  });

  it("extras: per width (wooden valance), percent (perforated tape), per height column (RM side guide)", () => {
    const s = sec("50 mm horizontal aluminium blind – C+T");
    const ex = extrasOf(s);
    const valance = ex.find((e) => e.kind === "perWidth" && e.name.startsWith("Wooden valance"))!;
    const tape = ex.find((e) => e.kind === "percent" && e.name.startsWith("Perforated tape"))!;
    expect(valance && tape).toBeTruthy();
    const a = anwisListPrice(key, { fabric: "g:0", [`x:${valance.id}`]: "true", [`x:${tape.id}`]: "true" }, 500, 300);
    // p. 39: 45 € + wooden valance 0,5 m 4,9 € + 15 % of 45 € (6,75 €)
    expect(a.base).toBe(4500);
    expect(a.extras.map((x) => x.cents).sort((x, y) => x - y)).toEqual([490, 675]);
    expect(a.list).toBe(4500 + 490 + 675);
    const rm = sec("RM 45 / RM 45+ roller blind");
    const guide = extrasOf(rm).find((e) => e.kind === "grid" && /side guide/i.test(e.name))!;
    const g = anwisListPrice(productKey(rm), { fabric: "g:A/M", [`x:${guide.id}`]: "true" }, 300, 1000);
    expect(g.extras[0].cents).toBe(1300); // p. 139: side guide / steel wires at 1,0 m = 13 €
  });

  it("the dialog view: sizes in mm, the fabric field (groups first, then codes), extras as checkboxes", () => {
    const v = anwisView(productKey(sec("RM 45 / RM 45+ roller blind")))!;
    expect(v.unit).toBe("mm");
    expect(v.supplier).toBe("anwis");
    const f = v.fields.find((x) => x.id === "fabric")!;
    expect(f.kind).toBe("colour");
    expect(f.options[0]).toMatchObject({ id: "g:A/M", def: true });
    expect(f.options.some((o) => o.id === "f:A300" && o.group === "A/M")).toBe(true);
    expect(v.fields.filter((x) => x.kind === "check").length).toBeGreaterThan(0);
    expect(v.limits?.wMax).toBeLessThanOrEqual(3500);
  });
});

describe("the owner's formula (15.12)", () => {
  it("100 € → 100 × 0,7 × 1,7 = 119 € per line; purchase 70 €", () => {
    expect(anwisSell(10000)).toBe(11900);
    expect(anwisPurchase(10000)).toBe(7000);
    const fx = anwisFx(10000);
    expect(renderFx(fx)).toBe("100 × 0.7 × 1.7");
    expect(fx.k).toEqual({ m: "rules:anwis.markup" });
    expect(anwisSell(6700)).toBe(7973); // 67 × 0.7 × 1.7 = 79.73
  });

  it("rules: defaults 0.30 / 1.7 / 15 €, stored over the defaults, bad numbers ignored", () => {
    expect(anwisRulesOf(undefined)).toEqual({ discount: 0.3, markup: 1.7, transport: 1500 });
    expect(DEFAULT_RULES.anwis).toEqual({ discount: 0.3, markup: 1.7, transport: 1500 });
    expect(mergeRules({ anwis: { markup: 1.8 } } as never).anwis).toEqual({ discount: 0.3, markup: 1.8, transport: 1500 });
    expect(anwisRulesOf({ discount: 2, markup: -1, transport: "x" })).toEqual({ discount: 0.3, markup: 1.7, transport: 1500 });
    expect(anwisSell(10000, { discount: 0.25, markup: 2, transport: 0 })).toBe(15000);
  });

  it("transport 15 € ONCE per estimate: a fee line with the first Anwis blind, gone with the last", () => {
    const line = (s: string | null) => ({ supplier: s ? { supplier: s } : null });
    type D = { positions: { extras: ReturnType<typeof line>[] }[]; fees: { name: string; price: number }[] };
    const empty: D = { positions: [{ extras: [] }, { extras: [] }], fees: [] };
    const one: D = structuredClone(empty); one.positions[0].extras.push(line("anwis"));
    syncAnwisTransport(empty, one, 1500);
    expect(one.fees).toEqual([{ name: ANWIS_FEE_NAME, price: 1500, supplier: "anwis" }]);
    const two: D = structuredClone(one); two.positions[1].extras.push(line("anwis"), line("zaluzi"));
    syncAnwisTransport(one, two, 1500);
    expect(two.fees).toHaveLength(1); // still one line for the whole estimate
    const edited: D = structuredClone(two); edited.fees[0].price = 2000;
    const three: D = structuredClone(edited); three.positions[0].extras = [];
    syncAnwisTransport(edited, three, 1500);
    expect(three.fees).toEqual([{ name: ANWIS_FEE_NAME, price: 2000, supplier: "anwis" }]); // the owner's edit stays while Anwis lines remain
    const none: D = structuredClone(three); none.positions[1].extras = [line("zaluzi")];
    syncAnwisTransport(three, none, 1500);
    expect(none.fees).toEqual([]);
  });
});

describe("nightly check helpers", () => {
  it("the next edition's file name", () => {
    expect(nextEditionUrl(L.url)).toBe("https://anwis.home.pl/e-anwis/Price_list/WEW/INTERNAL_SUN_PROTECTION_SYSTEMS_PRICE_LIST3.pdf");
    expect(nextEditionUrl("https://x/y.pdf")).toBeNull();
  });
});
