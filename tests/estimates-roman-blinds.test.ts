import { describe, expect, it } from "vitest";
import { roughParse } from "@/lib/estimates/parse";
import { smartInputFromParse } from "@/lib/estimates/fill";

// owner 10.12, смета №426: «требуются римские жалюзи» got an extra «Žalūzija» 383 € line. «Римские жалюзи» is ONE roman product.
const TEXT = "кухня, окно 2.25 шириной и 1.7 высотой. цена за метр ткани 18 евро. требуются римские жалюзи";

describe("римские жалюзи = одна римская штора", () => {
  it("rough parser: roman, no blinds extra", () => {
    const p = roughParse(TEXT).positions[0];
    expect(p.productType).toBe("roman");
    expect(p.extras).toEqual([]);
  });
  it("smart input drops a generic blinds extra next to a roman item (AI read the phrase twice)", () => {
    const out = roughParse(TEXT);
    out.positions[0].extras = [{ name: "Žalūzija", variant: "", qty: 1, priceEur: null }];
    const items = smartInputFromParse(out).positions[0].items;
    expect(items.map((i) => i.type)).toEqual(["roman"]);
  });
  it("separately named blinds still come through", () => {
    const p = roughParse("спальня 1.8 на 2.4 римская штора и деревянные жалюзи").positions[0];
    expect(p.extras.length).toBe(1);
    const out = roughParse("спальня 1.8 на 2.4 римская штора");
    out.positions[0].extras = [{ name: "Koka žalūzijas", variant: "", qty: 1, priceEur: null }];
    expect(smartInputFromParse(out).positions[0].items.some((i) => i.type === "blind")).toBe(true);
  });
});
