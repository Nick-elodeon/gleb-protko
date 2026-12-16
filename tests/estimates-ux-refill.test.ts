/**
 * UX audit 16.12, items 4 and 5: a recount (new size, an answered question, «Подобрать строки») keeps the person's work by what the
 * line MEANS, not by its place.
 *  №4 — the fabric (Serim → Peri) or the kind (tulle → curtain) changed in the table is what the recount computes; hand edits of a
 *       block whose kind changed stay.
 *  №5 — hand prices survive an answer that changes the variant (KS balts → melns) or the item count; what cannot be carried is
 *       counted (`lost`, the editor says «N ручных правок не перенесены — Вернуть»); «Подобрать строки» in a hand-typed window keeps
 *       every typed number and row.
 */
import { describe, it, expect } from "vitest";
import { applyChoice, fillDoc, mergeHand, refillPosition, smartPositionOf, smartPositionWithSize } from "@/lib/estimates/fill";
import { newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { SMART_CATALOG_SEED, type SmartInput, type SmartPosition } from "@/lib/estimates/smart";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem, PositionInput } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const start = (pos: SmartPosition): PositionInput => { const d = newDoc({ number: "1" }); d.positions = []; return fillDoc({ positions: [pos], montage: true } as SmartInput, DEFAULT_RULES, CATALOG, d).doc.positions[0]; };
const refill = (p: PositionInput, input = smartPositionOf(p)) => refillPosition(p, input, DEFAULT_RULES, CATALOG, true);
const inputOf = (p: PositionInput) => p.smart!.input as unknown as SmartPosition;

const TWO = (): SmartPosition => ({ title: "Zāle", windows: 1, openings: [{ width: 3, height: 2.6 }],
  items: [{ type: "curtain", fabric: "Serim", role: "tulle", ratio: 2 }, { type: "curtain", fabric: "Blek 24", ratio: 2 }, { type: "cornice", profile: "KS balts" }] });

describe("№4: the table's fabric / kind is what a recount computes", () => {
  it("a fresh fill remembers each block's item and kind", () => {
    const p = start(TWO());
    expect(p.blocks.map((b) => [b.lines.fabric.sv?.i, b.lines.fabric.sv?.bk])).toEqual([[0, "tulle"], [1, "blackout"]]);
  });

  it("fabric changed by hand (Serim → Peri Tull), then a new size: metres of Peri, not of Serim", () => {
    const p = start(TWO());
    p.blocks[0].lines.fabric.name = "Peri Tull";
    p.width = 4;
    expect(inputOf(p).items[0]).toMatchObject({ fabric: "Serim" });
    const sized = smartPositionWithSize(p).input;
    expect(sized.items[0]).toMatchObject({ type: "curtain", fabric: "Peri Tull", role: "tulle" });
    const q = refill(p).position;
    // the same as a window filled with Peri Tull from the start
    const peri = start({ ...TWO(), openings: [{ width: 4, height: 2.6 }], items: [{ type: "curtain", fabric: "Peri Tull", role: "tulle", ratio: 2 }, { type: "curtain", fabric: "Blek 24", ratio: 2 }, { type: "cornice", profile: "KS balts" }] });
    expect(q.blocks[0].lines.fabric.qty).toBeCloseTo(peri.blocks[0].lines.fabric.qty!, 3);
    expect(q.blocks[0].lines.fabric.name).toBe("Peri Tull");
    expect(q.blocks[0].kind).toBe("tulle");
    expect(inputOf(q).items[0]).toMatchObject({ fabric: "Peri Tull" });
  });

  it("a colour added to the same fabric («Blek 24» → «Blek 24 col 12») does not change the input (the said price stays)", () => {
    const pos = TWO();
    (pos.items[1] as { price?: number }).price = 4100;
    const p = start(pos);
    p.blocks[1].lines.fabric.name = "Blek 24 col 12";
    const it = smartPositionWithSize(p).input.items[1];
    expect(it).toMatchObject({ fabric: "Blek 24", price: 4100 });
  });

  it("another fabric drops the facts said for the old one (its price, roll width, pattern)", () => {
    const pos = TWO();
    Object.assign(pos.items[1], { price: 4100, rollWidth: 1.4, patterned: true });
    const p = start(pos);
    p.blocks[1].lines.fabric.name = "Peri Tull";
    const it = smartPositionWithSize(p).input.items[1] as Record<string, unknown>;
    expect(it.fabric).toBe("Peri Tull");
    expect(it.price).toBeUndefined(); expect(it.rollWidth).toBeUndefined(); expect(it.patterned).toBeUndefined();
    expect(it.role).toBe("blackout"); // the block on screen stays the blackout
  });

  it("kind changed in the table (tulle → curtain): the input follows, the hand price stays, nothing reported lost", () => {
    const p = start(TWO());
    p.blocks[0].kind = "curtain";
    p.blocks[0].lines.work.price = 555;
    p.blocks[0].lines.fabric.price = 1999;
    expect(smartPositionWithSize(p).input.items[0]).toMatchObject({ type: "curtain", role: "curtain" });
    const r = refill(p);
    expect(r.position.blocks[0].kind).toBe("curtain");
    expect(r.position.blocks[0].lines.work.price).toBe(555);
    expect(r.position.blocks[0].lines.fabric.price).toBe(1999);
    expect(r.lost).toBe(0);
    // and a later size change keeps it a curtain
    r.position.width = 3.5;
    expect(refill(r.position).position.blocks[0].kind).toBe("curtain");
  });

  it("kind changed to roman: the item becomes a roman blind of the same fabric", () => {
    const p = start(TWO());
    p.blocks[1].kind = "roman";
    const it = smartPositionWithSize(p).input.items[1];
    expect(it).toMatchObject({ type: "roman", fabric: "Blek 24" });
    const q = refill(p).position;
    expect(q.blocks.map((b) => b.kind)).toEqual(["tulle", "roman"]);
  });

  it("an older save without the item index: the k-th block ↔ the k-th curtain item", () => {
    const p = start(TWO());
    for (const b of p.blocks) { delete b.lines.fabric.sv!.i; delete b.lines.fabric.sv!.bk; }
    p.blocks[1].lines.fabric.name = "Peri Tull";
    p.blocks[0].kind = "curtain";
    const items = smartPositionWithSize(p).input.items;
    expect(items[0]).toMatchObject({ fabric: "Serim", role: "curtain" });
    expect(items[1]).toMatchObject({ fabric: "Peri Tull" });
  });
});

describe("№5: hand edits go with the line's meaning", () => {
  it("an answer that changes the rail's variant (KS balts → melns) keeps the hand price of the rail", () => {
    const p = start(TWO());
    const rail = p.extras.find((e) => e.sv?.k === "rail")!;
    expect(rail).toBeTruthy();
    rail.price = 3333;
    const input = smartPositionOf(p);
    (input.items.find((i) => i.type === "cornice") as { profile: string }).profile = "KS melns";
    const r = refill(p, input);
    const fresh = r.position.extras.find((e) => e.sv?.k === "rail")!;
    expect(fresh.sv!.variant).not.toBe(rail.sv!.variant);
    expect(fresh.price).toBe(3333);
    expect(r.lost).toBe(0);
  });

  it("items removed or re-ordered by an answer: hand edits follow their fabric, not the k-th place", () => {
    const p = start(TWO());
    p.blocks[1].lines.work.price = 777; // Blek 24 sewing, typed
    const input = smartPositionOf(p);
    input.items.splice(0, 1); // the tulle goes: Blek is item 0 now, block 0
    const r = refill(p, input);
    expect(r.position.blocks.map((b) => b.lines.fabric.name)).toEqual([p.blocks[1].lines.fabric.name]);
    expect(r.position.blocks[0].lines.work.price).toBe(777);
    expect(r.lost).toBe(0);
  });

  it("a hand price on a line that is gone is counted, not silently dropped", () => {
    const p = start(TWO());
    p.blocks[0].lines.fabric.price = 1111; // tulle
    p.blocks[0].lines.work.price = 222;
    const input = smartPositionOf(p);
    input.items.splice(0, 1);
    const r = refill(p, input);
    expect(r.lost).toBe(2);
  });

  it("a chip answer keeps the hand price (mergeHand matched by meaning)", () => {
    const p = start(TWO());
    p.blocks[1].lines.fabric.price = 4242;
    const r = refill(p, applyChoice(smartPositionOf(p), { key: "ratio", item: 1 }, "2.5"));
    expect(r.position.blocks[1].lines.fabric.price).toBe(4242);
    expect(r.lost).toBe(0);
  });

  it("«Подобрать строки» in a hand-typed window keeps every typed number and row", () => {
    const b = newBlock("curtain", { fabric: "Blek 24" });
    b.lines.fabric.price = 2500; b.lines.work.qty = 9; b.lines.hooks.discount = 10;
    const other = newBlock("other", { fabric: "Kaut kas" }); other.lines.fabric.qty = 1; other.lines.fabric.price = 1000;
    const rail = newExtra({ name: "Sliedes", variant: "KS, balts", unit: "m", price: 2100, rail: true, qty: 3 });
    const tie = newExtra({ name: "Atsēji", qty: 2, price: 900 });
    const p = newPosition({ room: "Guļamistaba", width: 2.4, height: 2.6, blocks: [b, other], extras: [rail, tie] });
    p.montage = { kind: "curtain", price: 4500 };
    const r = refill(p);
    const q = r.position;
    const cur = q.blocks.find((x) => x.lines.fabric.name === "Blek 24")!;
    expect(cur.lines.fabric.name).toBe("Blek 24");
    expect(cur.lines.fabric.price).toBe(2500);
    expect(cur.lines.work.qty).toBe(9);
    expect(cur.lines.hooks.discount).toBe(10);
    expect(cur.lines.fabric.qty).toBeGreaterThan(0); // the rest is suggested
    expect(q.blocks.some((x) => x.kind === "other" && x.lines.fabric.price === 1000)).toBe(true);
    const rails = q.extras.filter((e) => e.rail);
    expect(rails).toHaveLength(1);
    expect(rails[0].price).toBe(2100);
    expect(q.extras.some((e) => e.name === "Atsēji" && e.price === 900)).toBe(true);
    expect(q.montage.price).toBe(4500);
    expect(r.lost).toBe(0);
  });

  it("mergeHand of a window with itself changes nothing and loses nothing", () => {
    const p = start(TWO());
    p.blocks[0].lines.fabric.price = 1234;
    const r = mergeHand(p, p);
    expect(r.lost).toBe(0);
    expect(r.position.blocks[0].lines.fabric.price).toBe(1234);
    expect(r.position.extras).toHaveLength(p.extras.length);
  });
});
