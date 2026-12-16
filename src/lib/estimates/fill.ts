/**
 * Bridge between the editor document and the smart fill (src/lib/estimates/smart, `suggestLines` → `toDoc`):
 *  - a parsed description (text / voice) → SmartInput;
 *  - an existing editor position → SmartPosition («Подобрать строки»);
 *  - a chosen assumption chip → the changed SmartPosition (re-run);
 *  - the smart result → editor positions with «why» on every line, «needs price» marks and the assumptions kept per position.
 * Pure (no DB): the same on the server and in tests.
 */
import { suggestLines, zoneOf, type BlindItem, type BlindType, type Opening, type RomanItem, type SmartInput, type SmartItem, type SmartPosition, type SmartResult } from "./smart";
import type { CatalogItem, EstimateDoc, EstimateRules, PositionInput } from "./types";
import type { EstimateParseOutput } from "./parse";
import { evalFormula, renderFx, withValues, type Fx } from "./formula";
import { settleLive } from "./calc";
import { isRealFact } from "./said";
import { extraKey } from "./blank";

const BLIND_TYPES: [RegExp, BlindType][] = [[/koka|дерев|wood|bambu|бамбук/iu, "koka"], [/plis|плисс/iu, "plise"], [/kaset|кассет/iu, "kasete"], [/rullo|рулон/iu, "rullo"], [/alu|алюм/iu, "alu"], [/zebra|d\/n|день|зебр/iu, "zebra"], [/vert|вертик/iu, "vert"]];
export const blindTypeOf = (s: string): BlindType => BLIND_TYPES.find(([re]) => re.test(s))?.[1] ?? "other";
export const isBlindText = (s: string) => /žalūz|жалюз|rullo|рулон|plis|плисс|kaset|кассет/iu.test(s);

/** Lines the roman system computes itself: a separate «подъёмная система / механизм» extra is the same mechanism read twice. */
const isMechanismText = (s: string) => /paceļam|pacelšan|подъ[её]мн|механизм|mehānism/iu.test(s);
const isTapeText = (s: string) => /(?<!\p{L})(?:лент\p{L}*|lent[aeiu]s?|dekoratīv\p{L}*)(?!\p{L})/iu.test(s);

/** A parsed description → the smart input (sizes, fabrics, cornice, blinds, extras, montage, delivery). */
export function smartInputFromParse(out: EstimateParseOutput): SmartInput {
  const positions: SmartPosition[] = out.positions.map((p) => {
    const items: SmartItem[] = [];
    const price = (eur: number | null | undefined) => (eur !== null && eur !== undefined ? { price: Math.round(eur * 100) } : {});
    for (const b of p.blocks) {
      if (b.kind === "roman") items.push({ type: "roman", fabric: b.fabric, ...price(b.priceEur), ...(b.rollWidthM ? { rollWidth: b.rollWidthM } : {}) });
      // every sewing fact the text stated goes on the item (owner 15.12, №432): fabric width, cut, horizontal seams, double hem
      else items.push({ type: "curtain", fabric: b.fabric, ...(b.kind === "tulle" || b.kind === "blackout" ? { role: b.kind } : {}), ...(b.fold ? { ratio: b.fold } : {}), ...price(b.priceEur),
        ...(b.panels ? { panels: b.panels } : {}), ...(b.tape?.trim() ? { tape: b.tape.trim() } : {}),
        ...(b.rollWidthM ? { rollWidth: b.rollWidthM } : {}), ...(b.cut ? { cut: b.cut } : {}), ...(b.passes ? { passes: b.passes } : {}), ...(b.hemM ? { hem: b.hemM } : {}),
        // the combined curtain (owner 16.12, №439): the bottom of another fabric, the decorative tape, lining
        ...(b.bottom ? { bottom: { fabric: b.bottom.fabric.trim(), ...(b.bottom.joinM ? { join: b.bottom.joinM } : {}), ...(b.bottom.bandM ? { band: b.bottom.bandM } : {}), ...(b.bottom.priceEur != null ? { price: Math.round(b.bottom.priceEur * 100) } : {}) } } : {}),
        ...(b.trim ? { trim: { ...(b.trim.name.trim() ? { name: b.trim.name.trim() } : {}), ...(b.trim.priceEur != null ? { price: Math.round(b.trim.priceEur * 100) } : {}) } } : {}),
        ...(b.lining ? { lining: b.lining } : {}),
        // a patterned fabric (owner 16.12): + 0.50 repeat once to its metres; «без рисунка» → false (wins over the fabric family)
        ...(typeof b.patterned === "boolean" ? { patterned: b.patterned } : {}) });
    }
    // owner 10.12: any «римск* / romieš*» (жалюзи, шторы, aizkari, žalūzijas) is ONE roman item computed by the roman system
    if (p.productType === "roman" && !items.some((i) => i.type === "roman")) items.push({ type: "roman", fabric: "" });
    const roman = items.find((i): i is RomanItem => i.type === "roman");
    // the cornice as said (owner 15.12, №435: «черный KS, с веревками» → Sliede KS, melns + Aukla, ar slīdposmiem); not said → KS balts
    if (p.cornice || p.corniceM) items.push({ type: "cornice", profile: p.corniceProfile?.trim() || "KS balts", ...(p.corniceM ? { length: p.corniceM } : {}), ...(p.runners ? { runners: true } : {}) });
    if (roman && p.romanTape) {
      const t = p.romanTape;
      // owner 15.12 (№431): a roman tape runs on 3 sides (both sides + bottom) unless the text says otherwise
      roman.tape = { placement: t.placement ?? "sides3", ...(t.placement ? {} : { guessed: true }), ...price(t.priceEur), ...(t.name.trim() ? { name: t.name.trim() } : {}),
        ...(t.workPriceEur != null ? { workPrice: Math.round(t.workPriceEur * 100) } : {}), ...(t.seams ? { seams: t.seams } : {}) };
    }
    // a blind said with its fabric / colour (owner 15.12, №433): one blind per window, looked up in the supplier catalogs
    const said = !roman && p.blind ? p.blind : null;
    if (said) items.push({ type: "blind", blind: said.kind, fabric: said.fabric.trim(), ...(said.system?.trim() ? { systemSaid: said.system.trim() } : {}) });
    for (const e of p.extras) {
      const text = `${e.name} ${e.variant}`;
      if (said && isBlindText(text)) continue;
      if (roman) {
        // owner 10.12: «Жалюзи отдельно быть не может» — a position with a roman item has no blinds at all (смета №426)
        if (isBlindText(text) || p.productType === "blinds") continue;
        if (isMechanismText(text)) { if (e.priceEur !== null) roman.mechanismPrice = Math.round(e.priceEur * 100); continue; }
        if (isTapeText(text)) {
          if (!roman.tape) roman.tape = { placement: "sides3", guessed: true, ...price(e.priceEur), ...(e.variant.trim() ? { name: e.variant.trim() } : {}) };
          continue;
        }
      }
      if (isBlindText(e.name) || p.productType === "blinds") items.push({ type: "blind", blind: blindTypeOf(text), veids: e.variant || undefined, ...(e.qty ? { qty: e.qty } : {}), ...price(e.priceEur) });
      else items.push({ type: "extra", name: e.name, veids: e.variant, qty: e.qty ?? 1, price: e.priceEur !== null ? Math.round(e.priceEur * 100) : 0 });
    }
    if (p.productType === "blinds" && !roman && !items.some((i) => i.type === "blind")) items.push({ type: "blind", blind: "other" });
    // the cornice length IS the window width (owner 15.12, №435) when the width is not said
    const width = p.widthM ?? p.corniceM;
    // only real facts are asked as «unread» (never a request phrase like «посчитать шторы, карниз, монтаж и работу»)
    const unread = (p.unread ?? []).filter(isRealFact);
    return { title: p.room, windows: p.windows, openings: width && p.heightM ? [{ width, height: p.heightM }] : [], items, ...(unread.length ? { unread } : {}) };
  });
  return {
    positions, montage: out.montage !== false,
    // a delivery without a place: the model takes Riga and asks (delivery_zone chip)
    delivery: out.delivery === false ? { zone: "none" } : out.place ? { place: out.place } : out.delivery ? {} : undefined,
    ...(out.discountPercent ? { orderDiscountPct: out.discountPercent } : {}),
  };
}

/**
 * The window size typed in the editor («Loga platums / augstums», «Karniz, m», «Logu skaits») is the source of truth: the stored
 * input follows it (owner 15.12, смета №437). The MAIN opening (the first) takes the window width / height; a sub-opening keeps its
 * own stated width («0.715 + 0.715» panels), and follows only the HEIGHT when it was the same as the main one (a window height is
 * one for the whole window). The cornice item is the editor's «Karniz, m»: typed → its length, empty → follows the openings.
 * `before` — the openings as they were stored (what the lines were computed for): a supplier blind priced for that size is re-priced.
 */
export function resizeInput(input: SmartPosition, p: PositionInput): { input: SmartPosition; before: Opening[] } {
  const base = structuredClone(input);
  base.openings = base.openings ?? [];
  base.items = base.items ?? [];
  const before = base.openings.map((o) => ({ ...o }));
  const o0 = base.openings[0];
  if (o0) {
    const W = p.width && p.width > 0 ? p.width : o0.width, H = p.height && p.height > 0 ? p.height : o0.height;
    for (let i = 1; i < base.openings.length; i++) if (Math.abs(base.openings[i].height - o0.height) < 1e-9) base.openings[i].height = H;
    o0.width = W; o0.height = H;
  } else {
    // nothing stored yet (typed by hand): the window; «Karniz» stands in for a width that was not typed
    const w = p.width ?? p.cornice;
    if (w && p.height) base.openings = [{ width: w, height: p.height }];
  }
  base.title = p.room || base.title;
  base.windows = p.windows;
  for (const it of base.items) {
    if (it.type !== "cornice") continue;
    if (p.cornice && p.cornice > 0) it.length = p.cornice; else delete it.length;
  }
  return { input: base, before };
}

/** An editor position → the smart input for «Подобрать строки» (the stored input when the position came from a fill). */
export function smartPositionOf(p: PositionInput): SmartPosition { return smartPositionWithSize(p).input; }

/** `smartPositionOf` and the openings as they were stored before the editor's size was applied (for re-pricing supplier blinds). */
export function smartPositionWithSize(p: PositionInput): { input: SmartPosition; before: Opening[] } {
  const { input: base, before } = resizeInput(p.smart?.input ? (p.smart.input as unknown as SmartPosition) : { openings: [], items: [] }, p);
  if (p.smart?.input) { syncSupplierBlinds(base, p); syncBlocks(base, p); return { input: base, before }; }
  const items: SmartItem[] = [];
  for (const b of p.blocks) {
    const fabric = b.lines.fabric.name.trim();
    if (b.kind === "roman") items.push({ type: "roman", fabric });
    else if (b.kind !== "other") items.push({ type: "curtain", fabric, ...(b.kind === "tulle" || b.kind === "blackout" ? { role: b.kind } : {}), ...(b.fold ? { ratio: b.fold } : {}) });
  }
  const hasRoman = items.some((i) => i.type === "roman");
  // a «Kronšteini» row typed in the window stays (brackets as said), whatever «Кронштейны отдельной строкой» says
  const bracketRow = p.extras.some((e) => /kronšt|кроншт/iu.test(e.name));
  for (const e of p.extras) {
    // the roman system makes its own mechanism; a position with a roman blind has no separate blinds (owner 10.12)
    if (hasRoman && (isBlindText(e.name) || isMechanismText(e.name))) continue;
    if (e.rail) items.push({ type: "cornice", profile: [e.name, e.variant].filter(Boolean).join(" ") || "KS balts", ...(p.cornice ? { length: p.cornice } : {}), ...(bracketRow ? { brackets: {} } : {}) });
    else if (isBlindText(e.name) || e.supplier) items.push({ type: "blind", blind: blindTypeOf(`${e.name} ${e.variant}`), veids: e.variant || undefined, ...(e.qty ? { qty: e.qty } : {}), ...(e.price ? { price: e.price } : {}), ...(e.supplier ? { supplier: e.supplier } : {}) });
    else if (/kronšt|кроншт|aukla|slīdposm|liekum|savienoj|uzgaļ/iu.test(e.name)) continue; // brackets, cord, bends come with the cornice
    else items.push({ type: "extra", name: e.name, veids: e.variant, qty: e.qty ?? 1, unit: e.unit, price: e.price, ...(e.discount ? { discountPct: e.discount } : {}) });
  }
  base.items = items;
  if (p.montage.kind === "none") base.montage = { price: 0 };
  return { input: base, before };
}

/**
 * The stored input of a smart position follows the editor's supplier blind lines: a blind re-priced or changed by hand in «Цена от
 * поставщика» (another system / colour) is what a refill keeps — and its catalog questions are answered by that.
 */
function syncSupplierBlinds(input: SmartPosition, p: PositionInput): void {
  const items = input.items.filter((i): i is BlindItem => i.type === "blind");
  const lines = p.extras.filter((e) => e.supplier || (e.sv && isBlindText(e.sv.name)));
  if (!items.length || items.length !== lines.length) return;
  items.forEach((it, k) => {
    const e = lines[k];
    if (!e.supplier) return;
    const changed = !it.supplier || it.supplier.product !== e.supplier.product || it.supplier.supplier !== e.supplier.supplier || JSON.stringify(it.supplier.choices) !== JSON.stringify(e.supplier.choices) || it.supplier.w !== e.supplier.w || it.supplier.h !== e.supplier.h;
    it.supplier = e.supplier;
    it.price = e.price;
    if (e.variant) it.veids = e.variant;
    if (changed) { delete it.match; it.system = `${e.supplier.supplier}:${e.supplier.product}`; }
  });
}

const fabricKey = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const sameFabric = (a: string, b: string) => { const x = fabricKey(a), y = fabricKey(b); return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `); };
const CURTAIN_KINDS = new Set<string>(["tulle", "curtain", "blackout"]);

/**
 * The fabric and the kind changed by hand in the table (Serim → Peri, Тюль → Шторы) are what a refill computes (audit №4): the
 * k-th suggested block's item takes the typed fabric (its said price / roll width / pattern were of the old fabric and go) and the
 * block's kind (role, or roman ↔ curtain). Without it a new size counted metres of the old fabric and a kind change lost the
 * hand edits (the fresh block came back with the old kind).
 */
export function syncBlocks(input: SmartPosition, p: PositionInput): void {
  const order = input.items.map((it, i) => (it.type === "curtain" || it.type === "roman" ? i : -1)).filter((i) => i >= 0);
  p.blocks.filter((b) => b.lines.fabric.sv).forEach((b, k) => {
    const sv = b.lines.fabric.sv!;
    const idx = sv.i ?? order[k];
    let it = idx !== undefined ? input.items[idx] : undefined;
    if (!it || (it.type !== "curtain" && it.type !== "roman")) return;
    const name = b.lines.fabric.name.trim();
    // another fabric, not the same one with its colour added («Blek 24» → «Blek 24 col 12» keeps the said price)
    if (name && !sameFabric(name, sv.name) && !sameFabric(name, it.fabric)) {
      it.fabric = name;
      delete it.price; delete it.rollWidth;
      // the block stays what the table shows (a tulle block with a blackout-family fabric is still the tulle)
      if (it.type === "curtain") { delete it.patterned; if (!it.role && (b.kind === "tulle" || b.kind === "blackout")) it.role = b.kind; }
    }
    if (b.kind === "other") return;
    // the kind the block was suggested as; older saves: what the item says
    const was = sv.bk ?? (it.type === "roman" ? "roman" : it.role === "tulle" || it.role === "blackout" ? it.role : it.role === "curtain" ? "curtain" : null);
    if (was === b.kind || (was === null && b.kind === "curtain")) return;
    const keep = { fabric: it.fabric, ...(it.openings ? { openings: it.openings } : {}), ...(it.lining !== undefined ? { lining: it.lining } : {}) };
    if (b.kind === "roman") { if (it.type !== "roman") input.items[idx!] = it = { type: "roman", ...keep }; }
    else if (CURTAIN_KINDS.has(b.kind)) {
      if (it.type === "roman") input.items[idx!] = it = { type: "curtain", ...keep, ...(b.fold ? { ratio: b.fold } : {}) };
      it.role = b.kind as "tulle" | "curtain" | "blackout";
    }
  });
}

/** A chip choice («1:1.5», «pair», «cut by height», «30 €/m²», «existing cornice») → the changed input. Unknown key → unchanged. */
export function applyChoice(input: SmartPosition, a: { key: string; item?: number }, value: string): SmartPosition {
  const p = structuredClone(input);
  const it = a.item !== undefined ? p.items[a.item] : undefined;
  // «Сборка» of the editor: a ratio, or "" — back to the fabric's / role's default
  if (a.key === "ratio" && it?.type === "curtain") { const n = Number(value.replace(",", ".")); if (value.trim() === "" || !(n > 0)) delete it.ratio; else it.ratio = n; }
  else if (a.key === "panels" && it?.type === "curtain") it.panels = value === "1" ? 1 : 2;
  else if (a.key === "cut" && it?.type === "curtain") it.cut = value === "height" ? "height" : "width";
  // «рисунок +0,50» at the fabric (owner 16.12): «1» — patterned (the repeat once), «0» — plain (wins over the price list / family)
  else if (a.key === "patterned" && it?.type === "curtain") it.patterned = value === "1";
  else if (a.key === "roman_rate" && it?.type === "roman") it.sewingRate = Number(value);
  else if (a.key === "tape_place" && it?.type === "roman" && it.tape && (value === "sides3" || value === "perimeter" || value === "vertical" || value === "bottom")) it.tape = { ...it.tape, placement: value, guessed: undefined };
  // «Другая»: the price cell stays empty, marked «впишите цену»
  else if (a.key === "tape_work" && it?.type === "roman" && it.tape && value === "other") it.tape = { ...it.tape, workPrice: null };
  else if (a.key === "tape_work" && it?.type === "roman" && it.tape && value.trim() !== "" && Number.isFinite(Number(value))) it.tape = { ...it.tape, workPrice: Math.max(0, Math.round(Number(value))) };
  // «Лента по краям?»: one click adds the tape on 3 sides, «Нет» drops the question
  else if (a.key === "tape_add" && it?.type === "roman") { if (value === "none") { delete it.tape; it.noTape = true; } else { it.tape = { placement: "sides3" }; delete it.noTape; } }
  // a blind's colour / system from the catalog questions: the lookup and the supplier price run again (suggestPosition)
  else if (a.key === "blind_colour" && it?.type === "blind") {
    const c = it.match?.colours?.find((x) => x.id === value);
    if (it.supplier) it.system = `${it.supplier.supplier}:${it.supplier.product}`;
    it.fabric = c?.text ?? value;
    delete it.supplier; delete it.price; delete it.match; delete it.veids;
  } else if (a.key === "blind_system" && it?.type === "blind") {
    // the same words: the closest colour of that system is taken, the colour question stays
    it.system = value;
    delete it.supplier; delete it.price; delete it.match; delete it.veids;
  }
  // «Новый карниз от нас»: a cornice item of the chosen profile / rows (length follows the openings = window width), the rules add Sliedes, brackets, montage
  else if (a.key === "montage_curtains" && value.startsWith("new:")) {
    const [, profile, r] = value.split(":");
    if (profile && !p.items.some((x) => x.type === "cornice")) p.items.push({ type: "cornice", profile, rows: r === "1" ? 1 : 2 });
  }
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
    // remember the suggestion: a cell that differs later is a hand override (kept on refill, marked «вручную»)
    for (const b of p.blocks) for (const k of ["fabric", "work", "tape", "hooks"] as const) {
      const l = b.lines[k];
      l.sv = { name: l.name, qty: l.qty ?? 0, price: l.price ?? 0, discount: l.discount ?? 0 };
    }
    for (const e of p.extras) e.sv = { name: e.name, variant: e.variant, qty: e.qty ?? 0, price: e.price, discount: e.discount };
    if (p.montage.price !== null) p.montage.sv = p.montage.price;
    // «needs price» marks: walk the smart lines in the order toDoc turned them into blocks / extras
    const res = r.positions[pi];
    const BLOCK_KEY: Record<string, "fabric" | "work" | "tape" | "hooks"> = { fabric: "fabric", work: "work", tape: "tape", hooks: "hooks", roman_fabric: "fabric", roman_work: "work" };
    const blockOf = new Map<number, number>();
    const slots = new Set<string>();
    let ei = 0;
    for (const l of res.lines) {
      const key = l.slot ?? BLOCK_KEY[l.kind];
      // as toDoc: the first line of a kind fills the block slot, a second one (2nd roman blind's sewing) is a «Papildus» row
      if (key && !slots.has(`${l.item}:${key}`)) {
        slots.add(`${l.item}:${key}`);
        if (!blockOf.has(l.item)) {
          blockOf.set(l.item, blockOf.size);
          // the block remembers its item and the kind it was suggested as: the table's fabric / kind change reaches the input (№4)
          const fb = p.blocks[blockOf.get(l.item)!];
          if (fb?.lines.fabric.sv) { fb.lines.fabric.sv.i = l.item; fb.lines.fabric.sv.bk = fb.kind; }
        }
        const b = p.blocks[blockOf.get(l.item)!];
        if (b?.lines[key].sv) b.lines[key].sv!.k = l.kind;
        if (l.needs === "price" && b) b.lines[key].needs = "price";
      } else {
        if (p.extras[ei]?.sv) p.extras[ei].sv!.k = l.kind;
        if (l.needs === "price" && p.extras[ei]) p.extras[ei].needs = "price";
        ei++;
      }
    }
    const assumptions = r.assumptions.filter((a) => a.position === pi).map((a) => ({ key: a.key.slice(0, 40), ...(a.item !== undefined ? { item: a.item } : {}), text: a.text.slice(0, 400), ...(a.options ? { options: a.options.slice(0, 8).map((o) => ({ value: o.value.slice(0, 40), label: o.label.slice(0, 80) })) } : {}) }));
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
    const zone = d.zone ?? (d.place?.trim() ? zoneOf(d.place) ?? "manual" : "riga");
    const known = rules.delivery.find((z) => z.key === zone && z.price !== null);
    // the zone's price comes from the rules (same catalog rate the model used); an unknown place stays «manual» with an empty price
    doc.delivery = { mode: "company", zone: known ? known.key : "manual", price: known || result.delivery.needs ? null : result.delivery.price, place: d.place ?? "", why: result.delivery.why.slice(0, 400), ...(result.delivery.fx ? { fx: result.delivery.fx } : {}) };
  }
  if (input.orderDiscountPct) doc.discount = input.orderDiscountPct;
  // Order-level questions (delivery zone…) are not written into «Piezīmes» (that text goes to the client's PDF): the editor's
  // delivery block and the bot reply show them.
  return { doc, result };
}

const sameLink = (a: NonNullable<PositionInput["extras"][number]["supplier"]>, b: NonNullable<PositionInput["extras"][number]["supplier"]>) =>
  a.supplier === b.supplier && a.product === b.product && JSON.stringify(a.choices) === JSON.stringify(b.choices) && a.w === b.w && a.h === b.h;

/** Hand edits of a smart position: cells that differ from the suggestion, and lines added by hand. */
const differs = (a: number | null | undefined, b: number) => a !== null && a !== undefined && Math.abs(a - b) > 1e-9;

/**
 * The row now stands for something else than what the person edited (the «Lenta» slot was the sewing line, the input gained a named
 * tape and it is the material now): hand values of the old row do not carry over. Rows of an older save have no kind — the
 * suggested name tells.
 */
const meaningChanged = (a: { name: string; k?: string }, b: { name: string; k?: string }) => (a.k && b.k ? a.k !== b.k : a.name !== b.name);

/**
 * A quantity whose coefficient was edited by hand (`fx.o` holds the suggested numbers): the edited coefficients stay, every other
 * number (the window's W / H…) is the fresh one — so a changed window size reaches a quantity the person tuned (owner 15.12, №437).
 * null = the old formula no longer describes the quantity (a plain number typed over it), or the template changed.
 */
function reapplyFx(oldQty: number | null, oldFx: Fx | null, freshFx: Fx | null): { fx: Fx; qty: number } | null {
  if (!oldFx?.o || !freshFx || freshFx.t !== oldFx.t) return null;
  try {
    if (oldQty === null || Math.abs(evalFormula(renderFx(oldFx)) - oldQty) > 0.0051) return null;
    const edited: Record<string, number> = {};
    for (const k of Object.keys(oldFx.o)) if (k in oldFx.v && Math.abs(oldFx.v[k] - oldFx.o[k]) > 1e-9) edited[k] = oldFx.v[k];
    if (!Object.keys(edited).length) return null;
    const fx = withValues(freshFx, edited);
    return { fx, qty: evalFormula(renderFx(fx)) };
  } catch { return null; }
}

const rowName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const ACCESSORY = new Set(["bracket"]);

/**
 * Suggested rows of a window the person deleted: the remembered ones, and (estimates saved before the list existed, №437) a cornice
 * accessory missing next to its rail although the fill always makes it with that rail and nothing in the input asked for it.
 */
export function removedRowsOf(p: PositionInput): string[] {
  const out = new Set(p.smart?.removed ?? []);
  const kinds = new Set(p.extras.map((e) => e.sv?.k).filter(Boolean) as string[]);
  const input = p.smart?.input as unknown as SmartPosition | undefined;
  const cornice = input?.items?.find((x) => x.type === "cornice");
  if (kinds.has("rail") && cornice && cornice.type === "cornice" && cornice.brackets === undefined) {
    for (const k of ACCESSORY) if (!kinds.has(k) && !p.extras.some((e) => !e.sv && /kronst|кроншт/u.test(rowName(e.name)))) out.add(`k:${k}`);
  }
  return [...out];
}

/** Hand-edited cells of a suggested line / row (what a refill must carry): name, quantity (number or formula), price, discount. */
function editsOf(o: { name: string; qty: number | null; qf: string | null; price: number | null; discount: number | null; variant?: string; sv?: { name: string; qty: number; price: number; discount: number; variant?: string } | null }): number {
  if (!o.sv) return 0;
  return Number(o.name !== o.sv.name) + Number(o.variant !== undefined && o.variant !== o.sv.variant) + Number(differs(o.qty, o.sv.qty) || !!o.qf) + Number(differs(o.price, o.sv.price)) + Number(differs(o.discount, o.sv.discount));
}

type Block = PositionInput["blocks"][number];
/**
 * Which fresh block stands for an old one — by meaning, not by place (audit №5): the same item with the same fabric, the same fabric
 * and kind, the same item (its fabric or kind changed), the k-th one of the kind (older saves without the item index), the same
 * fabric. A hand window's blocks (no suggestion) by fabric and kind, then the k-th of the kind.
 */
function matchBlocks(olds: Block[], fresh: Block[]): Map<Block, Block> {
  const used = new Set<Block>(), out = new Map<Block, Block>();
  const keys = (b: Block) => new Set([b.lines.fabric.sv?.name, b.lines.fabric.name].filter((x): x is string => !!x?.trim()).map(fabricKey));
  const fk = (b: Block) => fabricKey(b.lines.fabric.sv?.name ?? b.lines.fabric.name);
  const ofKind = (list: Block[], b: Block) => list.filter((x) => x.kind === b.kind);
  const steps: ((o: Block, f: Block) => boolean)[] = [
    (o, f) => o.lines.fabric.sv?.i !== undefined && o.lines.fabric.sv.i === f.lines.fabric.sv?.i && keys(o).has(fk(f)),
    (o, f) => o.kind === f.kind && keys(o).has(fk(f)),
    (o, f) => o.lines.fabric.sv?.i !== undefined && o.lines.fabric.sv.i === f.lines.fabric.sv?.i,
    (o, f) => o.lines.fabric.sv?.i === undefined && o.kind === f.kind && ofKind(olds, o).indexOf(o) === ofKind(fresh, f).indexOf(f),
    (o, f) => keys(o).has(fk(f)),
  ];
  for (const step of steps) for (const o of olds) {
    if (out.has(o)) continue;
    const f = fresh.find((x) => !used.has(x) && step(o, x));
    if (f) { out.set(o, f); used.add(f); }
  }
  return out;
}

type Extra = PositionInput["extras"][number];
/** Which fresh row stands for an old suggested one: the same name + variant, the same kind and name (the variant changed: KS balts → melns), the same kind. */
function matchExtras(olds: Extra[], fresh: Extra[]): Map<Extra, Extra> {
  const used = new Set<Extra>(), out = new Map<Extra, Extra>();
  const kind = (e: Extra) => (e.sv?.k && e.sv.k !== "extra" ? e.sv.k : null);
  const steps: ((o: Extra, f: Extra) => boolean)[] = [
    (o, f) => o.sv!.name === f.sv!.name && o.sv!.variant === f.sv!.variant,
    (o, f) => rowName(o.sv!.name) === rowName(f.sv!.name) && kind(o) === kind(f),
    (o, f) => kind(o) !== null && kind(o) === kind(f),
  ];
  for (const step of steps) for (const o of olds) {
    if (out.has(o)) continue;
    const f = fresh.find((x) => x.sv && !used.has(x) && step(o, x));
    if (f) { out.set(o, f); used.add(f); }
  }
  return out;
}

/**
 * Carry the person's work over a fresh suggestion: overridden cells (name / qty / price / discount differing from `sv`) of suggested
 * blocks and rows — matched by what the line means (`matchBlocks`, `matchExtras`), the montage price if typed, and every block /
 * extra line added by hand. Only automatic values are recalculated.
 */
export function mergeHandEdits(fresh: PositionInput, old: PositionInput): PositionInput { return mergeHand(fresh, old).position; }

/**
 * `mergeHandEdits` and how many hand-edited cells found no line to go to (`lost`: the row is gone or means something else now —
 * the editor says «N ручных правок не перенесены» with «Вернуть»). `hand` — the old window was typed by hand («Подобрать строки» in
 * it): every typed number of a block line (not null = typed) and every typed row is the person's and stays.
 */
export function mergeHand(fresh: PositionInput, old: PositionInput, hand = false): { position: PositionInput; lost: number } {
  const np = structuredClone(fresh);
  let lost = 0;
  const oldSmart = hand ? old.blocks : old.blocks.filter((b) => b.lines.fabric.sv);
  const bm = matchBlocks(oldSmart, np.blocks);
  // the gathering ratio lives in the input (the «Сборка» select answers it): the fresh block's ratio is the truth
  for (const ob of oldSmart) {
    const b = bm.get(ob);
    if (hand) {
      if (!b) continue; // pushed below as it was
      for (const k of ["fabric", "work", "tape", "hooks"] as const) {
        const o = ob.lines[k], n = b.lines[k];
        if (k === "fabric" && o.name.trim()) n.name = o.name;
        if (o.qty !== null) { n.qty = o.qty; n.qf = o.qf; n.fx = o.fx; }
        if (o.price !== null) { n.price = o.price; n.needs = null; }
        if (o.discount !== null) n.discount = o.discount;
        if (o.cost !== null) n.cost = o.cost;
      }
      continue;
    }
    for (const k of ["fabric", "work", "tape", "hooks"] as const) {
      const o = ob.lines[k], n = b?.lines[k];
      if (!o.sv) continue;
      if (!n || (n.sv && meaningChanged(o.sv, n.sv))) { lost += editsOf(o); continue; }
      if (o.name !== o.sv.name) n.name = o.name;
      if (differs(o.qty, o.sv.qty)) { const re = reapplyFx(o.qty, o.fx, n.fx); if (re) { n.qty = re.qty; n.fx = re.fx; } else { n.qty = o.qty; n.fx = o.fx; } } // a typed number stays; an edited coefficient stays, the size is the fresh one
      if (o.qf) { n.qf = o.qf; n.qty = o.qty; } // a formula typed by hand stays (with its value)
      if (differs(o.price, o.sv.price)) { n.price = o.price; n.needs = null; }
      if (differs(o.discount, o.sv.discount)) n.discount = o.discount;
      if (o.cost !== null) n.cost = o.cost;
    }
  }
  np.blocks.push(...(hand ? old.blocks.filter((b) => !bm.has(b)) : old.blocks.filter((b) => !b.lines.fabric.sv)).map((b) => structuredClone(b)));
  // suggested rows the person deleted stay deleted; a row typed by hand under the same name stands for the suggested one (no twins)
  const removed = new Set(removedRowsOf(old));
  const handNames = new Set(old.extras.filter((e) => !e.sv).map((e) => rowName(e.name)).filter(Boolean));
  const handRail = hand && old.extras.some((e) => !e.sv && e.rail);
  np.extras = np.extras.filter((e) => !(e.sv && (removed.has(extraKey(e.sv)) || (e.sv.k && removed.has(`k:${e.sv.k}`)) || handNames.has(rowName(e.sv.name)) || (handRail && e.sv.k === "rail"))));
  if (np.smart) {
    if (removed.size) np.smart.removed = [...removed].slice(0, 40);
    // the question about a deleted row goes with it («Кронштейнов 8 шт… Верно?» for brackets nobody wants)
    if (removed.has("k:bracket") || [...handNames].some((n) => /kronst|кроншт/u.test(n))) np.smart.assumptions = np.smart.assumptions.filter((a) => a.key !== "brackets");
  }
  const oldSv = old.extras.filter((e) => e.sv);
  const em = matchExtras(oldSv, np.extras);
  for (const o of oldSv) {
    const e = em.get(o);
    if (!e) { lost += editsOf(o); continue; }
    if (!o.sv) continue;
    if (o.name !== o.sv.name) e.name = o.name;
    if (o.variant !== o.sv.variant) e.variant = o.variant;
    if (differs(o.qty, o.sv.qty)) { const re = reapplyFx(o.qty, o.fx, e.fx); if (re) { e.qty = re.qty; e.fx = re.fx; } else { e.qty = o.qty; e.fx = o.fx; } }
    if (o.qf) { e.qf = o.qf; e.qty = o.qty; }
    if (differs(o.price, o.sv.price)) { e.price = o.price; e.needs = null; }
    if (differs(o.discount, o.sv.discount)) e.discount = o.discount;
    if (o.cost !== null) e.cost = o.cost;
    // a blind priced from a supplier keeps its link and price over a refill — unless the refill priced another choice (a chip)
    if (o.supplier && (!e.supplier || sameLink(o.supplier, e.supplier))) { e.supplier = o.supplier; e.price = o.price; e.needs = null; }
  }
  // a hand-added lining / trim line follows its block into the fresh blocks
  const blockId = new Map<string, string>();
  for (const [o, n] of bm) blockId.set(o.id, n.id);
  np.extras.push(...old.extras.filter((e) => !e.sv).map((e) => {
    const c = structuredClone(e);
    if (c.attach) { const to = blockId.get(c.attach.block); if (to) c.attach.block = to; }
    return c;
  }));
  if (old.montage.price !== null && (old.montage.sv === undefined || old.montage.price !== old.montage.sv || old.montage.qf)) { np.montage.price = old.montage.price; np.montage.kind = old.montage.kind; if (old.montage.qf) np.montage.qf = old.montage.qf; if (old.montage.fx) np.montage.fx = old.montage.fx; else delete np.montage.fx; }
  return { position: np, lost };
}

/**
 * «Подобрать строки» for one position, a chip choice or «Обновить цены»: recalculated from its input; id, room, windows, note and
 * every hand edit of a position that came from the smart fill are kept (`mergeHandEdits`). A hand-typed position is re-suggested.
 */
export function refillPosition(p: PositionInput, input: SmartPosition, rules: EstimateRules, catalog: readonly CatalogItem[], montage: boolean): { position: PositionInput; result: SmartResult; lost: number } {
  const si: SmartInput = { positions: [input], montage };
  const result = suggestLines(si, catalog, rules);
  const [fresh] = positionsFromSmart(result, si);
  // a hand-typed window keeps every number typed in it too (audit №5: «Подобрать строки» replaced everything)
  const { position: np, lost } = mergeHand(fresh, p, !p.smart);
  np.id = p.id;
  np.room = p.room || np.room;
  if (p.productType && !np.productType) np.productType = p.productType;
  np.note = p.note || np.note;
  if (!np.cornice && p.cornice) np.cornice = p.cornice;
  // hand formulas with words («высота × 12 + лента × 3») follow the new sizes
  settleLive(np, { montageMode: montage ? "with" : "without" }, rules, catalog);
  return { position: np, result, lost };
}
