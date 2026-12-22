/**
 * GOLDEN CASE — estimate №443 (Irina's Google sheet «Tāme (443)») vs the service's №444 for the same client text (22.12).
 * Owner 22.12: «сравни свою смету со сметой 443 … чтобы впредь ты не ломался и считал такое без ошибок».
 * The numbers below are the sheet's own, line by line (Ciemiņu istaba, W 3.40 × H 2.80: Yildiz 102 1:2 + Elara Pink Tint 1:1.5).
 */
import { describe, expect, it } from "vitest";
import { suggestLines, SMART_CATALOG_SEED, type SmartLine } from "@/lib/estimates/smart";
import { enforceSaid } from "@/lib/estimates/said";
import { EstimateParseOutput } from "@/lib/estimates/parse";
import type { CatalogItem } from "@/lib/estimates/types";

const fab = (code: string, name: string, price: number, extra: Record<string, unknown> = {}) =>
  ({ id: code, kind: "fabric", code, name, unit: "m", price, cost: null, data: extra }) as unknown as CatalogItem;
// the live catalog: Elara is a supplier fabric with a 2.9 m roll
const CATALOG = [
  ...(SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })) as CatalogItem[]),
  fab("yildiz102", "Yildiz 102", 1600),
  fab("elara-pink", "Elara Pink Tint", 5400, { supplier: "angelo", blockKind: "blackout", rollWidth: 2.9 }),
];
const find = (l: SmartLine[], kind: string, name?: string) => l.filter((x) => x.kind === kind && (!name || x.veids === name || x.name === name))[0];

describe("№443 Ciemiņu istaba, line by line", () => {
  const r = suggestLines({
    positions: [{ openings: [{ width: 3.4, height: 2.8 }], windows: 1, items: [
      { type: "curtain", fabric: "Yildiz 102", ratio: 2, role: "tulle" },
      { type: "curtain", fabric: "Elara Pink Tint", ratio: 1.5, panels: 2 },
    ] }],
  } as never, CATALOG, {});
  const lines = r.positions[0].lines;
  const tulle = lines.filter((l) => l.item === 0), dense = lines.filter((l) => l.item === 1);

  it("tulle: 7 m of Yildiz, sewing 19.8 m (2 side edges + 2 seams of tape), tape 7.1", () => {
    expect(find(tulle, "fabric")!.qty).toBe(7);
    expect(find(tulle, "work")!.qty).toBeCloseTo(19.8, 6);
    expect(find(tulle, "tape")!.qty).toBeCloseTo(7.1, 6);
  });
  it("Elara (roll 2.9, height 2.8) is cut ACROSS: 3.4 × 1.5 + 0.3 = 5.4 m, not 6 m by drops", () => {
    expect(find(dense, "fabric")!.qty).toBeCloseTo(5.4, 6);
    expect(find(dense, "tape")!.qty).toBeCloseTo(5.5, 6);
    expect(find(dense, "work")!.qty).toBeCloseTo(27.7, 6);
  });
  it("a roll said in the text still decides: 2.9 − 0.2 = 2.7, so H 2.8 is cut by drops", () => {
    const t = suggestLines({ positions: [{ openings: [{ width: 3.4, height: 2.8 }], windows: 1, items: [{ type: "curtain", fabric: "Elara Pink Tint", ratio: 1.5, panels: 2, rollWidth: 2.9 }] }] } as never, CATALOG, {});
    expect(find(t.positions[0].lines, "fabric")!.qty).toBe(6);
  });
});

describe("the model's «2 panels» on a tulle with nothing said in the text", () => {
  it("is dropped (one panel by the rule), a pair said in the text stays", () => {
    const mk = () => EstimateParseOutput.parse({ notes: "", positions: [{ room: "Ciemiņu", productType: "curtains", windows: 1, widthM: 3.4, heightM: 2.8,
      blocks: [{ kind: "tulle", fabric: "Yildiz 102", fold: 2, panels: 2 }, { kind: "blackout", fabric: "Elara Pink Tint", fold: 1.5, panels: 2 }], extras: [], unread: [], toCheck: [] }] });
    const plain = enforceSaid("Ciemiņu istaba W 3.40 H 2.80 Audums 1 Yildiz 102, 1:2; audums 2 Elara Pink Tint 1:1.5", mk());
    expect(plain.positions[0].blocks[0].panels ?? null).toBeNull();
    expect(plain.positions[0].blocks[1].panels).toBe(2);
    const said = enforceSaid("Ciemiņu istaba W 3.40 H 2.80 Yildiz 102 1:2 pāris", mk());
    expect(said.positions[0].blocks[0].panels).toBe(2);
  });
});
