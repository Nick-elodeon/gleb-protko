/**
 * Bridge between the editor document and the smart fill (src/lib/estimates/smart, `suggestLines` → `toDoc`):
 *  - a parsed description (text / voice) → SmartInput;
 *  - an existing editor position → SmartPosition («Подобрать строки»);
 *  - a chosen assumption chip → the changed SmartPosition (re-run);
 *  - the smart result → editor positions with «why» on every line, «needs price» marks and the assumptions kept per position.
 * Pure (no DB): the same on the server and in tests.
 */
import { suggestLines, type BlindType, type SmartInput, type SmartItem, type SmartPosition, type SmartResult } from "./smart";
import type { CatalogItem, EstimateDoc, EstimateRules, PositionInput } from "./types";
import type { EstimateParseOutput } from "./parse";

const BLIND_TYPES: [RegExp, BlindType][] = [[/koka|дерев|wood|bambu|бамбук/iu, "koka"], [/plis|плисс/iu, "plise"], [/kaset|кассет/iu, "kasete"], [/rullo|рулон/iu, "rullo"], [/alu|алюм/iu, "alu"], [/zebra|d\/n|день|зебр/iu, "zebra"], [/vert|вертик/iu, "vert"]];
export const blindTypeOf = (s: string): BlindType => BLIND_TYPES.find(([re]) => re.test(s))?.[1] ?? "other";
const isBlindText = (s: string) => /žalūz|жалюз|rullo|рулон|plis|плисс|kaset|кассет/iu.test(s);

/** A parsed description → the smart input (sizes, fabrics, cornice, blinds, extras, montage, delivery). */
export function smartInputFromParse(out: EstimateParseOutput): SmartInput {
  const positions: SmartPosition[] = out.positions.map((p) => {
    const items: SmartItem[] = [];
    for (const b of p.blocks) {
      if (b.kind === "roman") items.push({ type: "roman", fabric: b.fabric });
      else items.push({ type: "curtain", fabric: b.fabric, ...(b.kind === "tulle" || b.kind === "blackout" ? { role: b.kind } : {}), ...(b.fold ? { ratio: b.fold } : {}) });
    }
    if (p.productType === "roman" && !p.blocks.some((b) => b.kind === "roman")) items.push({ type: "roman", fabric: "" });
    if (p.cornice || p.corniceM) items.push({ type: "cornice", profile: "KS balts", ...(p.corniceM ? { length: p.corniceM } : {}) });
    for (const e of p.extras) {
      if (isBlindText(e.name) || p.productType === "blinds") items.push({ type: "blind", blind: blindTypeOf(`${e.name} ${e.variant}`), veids: e.variant || undefined, ...(e.qty ? { qty: e.qty } : {}), ...(e.priceEur !== null ? { price: Math.round(e.priceEur * 100) } : {}) });
      else items.push({ type: "extra", name: e.name, veids: e.variant, qty: e.qty ?? 1, price: e.priceEur !== null ? Math.round(e.priceEur * 100) : 0 });
    }
    if (p.productType === "blinds" && !items.some((i) => i.type === "blind")) items.push({ type: "blind", blind: "other" });
    return { title: p.room, windows: p.windows, openings: p.widthM && p.heightM ? [{ width: p.widthM, height: p.heightM }] : [], items };
  });
  return {
    positions, montage: out.montage !== false,
    delivery: out.delivery === false ? { zone: "none" } : out.place ? { place: out.place } : out.delivery ? { zone: "riga" } : undefined,
    ...(out.discountPercent ? { orderDiscountPct: out.discountPercent } : {}),
  };
}

/** An editor position → the smart input for «Подобрать строки» (the stored input when the position came from a fill). */
export function smartPositionOf(p: PositionInput): SmartPosition {
  // the opening is the window (finished width); a longer cornice is its own item length
  const w = p.width ?? p.cornice;
  const base: SmartPosition = p.smart?.input ? (structuredClone(p.smart.input) as unknown as SmartPosition) : { openings: [], items: [] };
  if (w && p.height) base.openings = [{ width: w, height: p.height }, ...base.openings.slice(1)];
  base.title = p.room || base.title;
  base.windows = p.windows;
  if (p.smart?.input) return base;
  const items: SmartItem[] = [];
  for (const b of p.blocks) {
    const fabric = b.lines.fabric.name.trim();
    if (b.kind === "roman") items.push({ type: "roman", fabric });
    else if (b.kind !== "other") items.push({ type: "curtain", fabric, ...(b.kind === "tulle" || b.kind === "blackout" ? { role: b.kind } : {}), ...(b.fold ? { ratio: b.fold } : {}) });
  }
  for (const e of p.extras) {
    if (e.rail) items.push({ type: "cornice", profile: [e.name, e.variant].filter(Boolean).join(" ") || "KS balts", ...(p.cornice ? { length: p.cornice } : {}) });
    else if (isBlindText(e.name)) items.push({ type: "blind", blind: blindTypeOf(`${e.name} ${e.variant}`), veids: e.variant || undefined, ...(e.qty ? { qty: e.qty } : {}), ...(e.price ? { price: e.price } : {}) });
    else if (/kronšt|кроншт|aukla|slīdposm|liekum|savienoj|uzgaļ/iu.test(e.name)) continue; // brackets, cord, bends come with the cornice
    else items.push({ type: "extra", name: e.name, veids: e.variant, qty: e.qty ?? 1, unit: e.unit, price: e.price, ...(e.discount ? { discountPct: e.discount } : {}) });
  }
  base.items = items;
  if (p.montage.kind === "none") base.montage = { price: 0 };
  return base;
}

/** A chip choice («1:1.5», «pair», «cut by height», «30 €/m²», «existing cornice») → the changed input. Unknown key → unchanged. */
export function applyChoice(input: SmartPosition, a: { key: string; item?: number }, value: string): SmartPosition {
  const p = structuredClone(input);
  const it = a.item !== undefined ? p.items[a.item] : undefined;
  if (a.key === "ratio" && it?.type === "curtain") it.ratio = Number(value);
  else if (a.key === "panels" && it?.type === "curtain") it.panels = value === "1" ? 1 : 2;
  else if (a.key === "cut" && it?.type === "curtain") it.cut = value === "height" ? "height" : "width";
  else if (a.key === "roman_rate" && it?.type === "roman") it.sewingRate = Number(value);
  else if (a.key === "montage_curtains") p.montage = value === "none" ? { ...(p.montage ?? {}), price: 0 } : { ...(p.montage ?? {}), existingCornice: true };
  else if (a.key === "montage_min") p.montage = { ...(p.montage ?? {}), perBlindEur: Number(value) || 25 };
  return p;
}

/** Smart result → editor positions: explicit numbers, «why» per line, «needs price» marks, assumptions per position. */
export function positionsFromSmart(r: SmartResult, input: SmartInput): PositionInput[] {
  return r.doc.positions.map((p, pi) => {
    for (const b of p.blocks) for (const k of ["fabric", "work", "tape", "hooks"] as const) {
      const w = r.doc.why[`${b.id}:${k}`];
      if (w) b.lines[k].why = w.slice(0, 400);
    }
    for (const e of p.extras) { const w = r.doc.why[e.id]; if (w) e.why = w.slice(0, 400); }
    const mw = r.doc.why[`${p.id}:montage`];
    if (mw) p.montage.why = mw.slice(0, 400);
    // «needs price» marks: walk the smart lines in the order toDoc turned them into blocks / extras
    const res = r.positions[pi];
    const BLOCK_KEY: Record<string, "fabric" | "work" | "tape" | "hooks"> = { fabric: "fabric", work: "work", tape: "tape", hooks: "hooks", roman_fabric: "fabric", roman_work: "work" };
    const blockOf = new Map<number, number>();
    let ei = 0;
    for (const l of res.lines) {
      const key = BLOCK_KEY[l.kind];
      if (key) {
        if (!blockOf.has(l.item)) blockOf.set(l.item, blockOf.size);
        if (l.needs === "price") { const b = p.blocks[blockOf.get(l.item)!]; if (b) b.lines[key].needs = "price"; }
      } else {
        if (l.needs === "price" && p.extras[ei]) p.extras[ei].needs = "price";
        ei++;
      }
    }
    const assumptions = r.assumptions.filter((a) => a.position === pi).map((a) => ({ key: a.key.slice(0, 40), ...(a.item !== undefined ? { item: a.item } : {}), text: a.text.slice(0, 400), ...(a.options ? { options: a.options.slice(0, 8) } : {}) }));
    p.smart = { input: input.positions[pi] as unknown as Record<string, unknown>, assumptions };
    // «Izstrādājuma veids» by what the position holds (the sheet's words); the cornice length the person named
    const items = input.positions[pi]?.items ?? [];
    const has = (t: string) => items.some((x) => x.type === t);
    const curtains = has("curtain"), blinds = has("blind"), roman = has("roman");
    p.productType = curtains && blinds ? "Aizkari, žalūzijas" : roman && !curtains ? "Romiešu aizkari" : blinds && !curtains ? "Žalūzijas" : "Aizkari";
    const cornice = items.find((x) => x.type === "cornice");
    if (cornice && cornice.type === "cornice" && cornice.length) p.cornice = cornice.length;
    return p;
  });
}

/** Run the fill for a whole description and apply montage / delivery / discount to the document. */
export function fillDoc(input: SmartInput, rules: EstimateRules, catalog: readonly CatalogItem[], doc: EstimateDoc): { doc: EstimateDoc; result: SmartResult } {
  const result = suggestLines(input, catalog, rules);
  doc.positions.push(...positionsFromSmart(result, input));
  if (input.montage === false) doc.montageMode = "without";
  const d = input.delivery;
  if (d?.zone === "none") doc.delivery = { ...doc.delivery, mode: "client" };
  else if (d && result.delivery) {
    const known = rules.delivery.find((z) => z.price === result.delivery!.price && z.price !== null && (d.zone ? z.key === d.zone : true));
    doc.delivery = { mode: "company", zone: result.delivery.needs ? "manual" : known?.key ?? "manual", price: result.delivery.needs || known ? null : result.delivery.price, place: d.place ?? "" };
  }
  if (input.orderDiscountPct) doc.discount = input.orderDiscountPct;
  const general = result.assumptions.filter((a) => a.position === undefined).map((a) => a.text);
  if (general.length) doc.notes = [doc.notes, ...general.map((x) => `⚠ ${x}`)].filter(Boolean).join("\n").slice(0, 4000);
  return { doc, result };
}

/** «Подобрать строки» for one position (or a chip choice): the position is replaced, its id, room and windows kept. */
export function refillPosition(p: PositionInput, input: SmartPosition, rules: EstimateRules, catalog: readonly CatalogItem[], montage: boolean): { position: PositionInput; result: SmartResult } {
  const si: SmartInput = { positions: [input], montage };
  const result = suggestLines(si, catalog, rules);
  const [np] = positionsFromSmart(result, si);
  np.id = p.id;
  np.room = p.room || np.room;
  if (p.productType && !np.productType) np.productType = p.productType;
  np.note = p.note || np.note;
  if (!np.cornice && p.cornice) np.cornice = p.cornice;
  return { position: np, result };
}
