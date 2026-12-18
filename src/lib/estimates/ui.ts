/**
 * Pure helpers of the estimate editor (no React, no DOM): what counts as a blind row, the product kind of a window filled from its
 * lines, the open questions of the smart fill, copy / paste of rows, blocks and windows, and the undo / redo stack of documents.
 * Kept here so they are tested without a browser (tests/estimates-ui.test.ts).
 */
import { clonePosition, extraKey, rid } from "./blank";
import type { EstimateResult, PositionResult, Warning } from "./calc";
import type { BlockInput, EstimateDoc, EstimateRules, ExtraInput, LineInput, LineKey, PositionInput } from "./types";

import { looksLikeBlind } from "./attach";
export { attachedTo, looksLikeBlind } from "./attach";
/** An extra line of a window that belongs to its «Žalūzijas» product (priced from a supplier or named as a blind). */
export const isBlindExtra = (e: Pick<ExtraInput, "name" | "variant" | "supplier">) => !!e.supplier || looksLikeBlind(`${e.name} ${e.variant}`);

/** «Izstrādājuma veids» of a window from its lines: Aizkari / Romiešu aizkari / Žalūzijas and their combinations. */
export function autoKind(p: Pick<PositionInput, "blocks" | "extras">): string {
  const parts: string[] = [];
  if (p.blocks.some((b) => b.kind !== "roman")) parts.push("Aizkari");
  if (p.blocks.some((b) => b.kind === "roman")) parts.push("Romiešu aizkari");
  if (p.extras.some(isBlindExtra)) parts.push("Žalūzijas");
  return parts.map((s, i) => (i ? s.charAt(0).toLowerCase() + s.slice(1) : s)).join(", ");
}

/**
 * Keeps each window's «Izstrādājuma veids» filled from its lines (owner: «заполняется сам»): a window whose kind was empty or
 * was the automatic one before the change follows its lines; a kind typed by a person stays as typed.
 */
export function syncKinds(before: EstimateDoc, after: EstimateDoc): void {
  const was = new Map(before.positions.map((p) => [p.id, p]));
  for (const p of after.positions) {
    const old = was.get(p.id);
    const auto = autoKind(p);
    const cur = p.productType.trim();
    const followed = !cur || (old ? cur === old.productType.trim() && (cur === autoKind(old) || !old.productType.trim()) : false);
    if (followed && auto && cur !== auto) p.productType = auto;
  }
}

/** A window somebody started filling (a size, a room, a fabric or a line) — the same test as the server's «append». */
export const usedPosition = (p: PositionInput) => !!(p.width || p.height || p.cornice || p.room.trim() || p.extras.length || p.blocks.some((x) => x.lines.fabric.name.trim()));
/** Nothing typed yet: the assistant panel opens by itself. */
export const isEmptyDoc = (d: EstimateDoc) => !d.positions.some(usedPosition);

/** «Logs 2»: a window's name as in the sheet. */
export const windowTitle = (i: number) => `Logs ${i + 1}`;

// ------------------------------------------------------------------ questions («Взято по умолчанию — проверьте»)

export type Question = { positionId: string; pi: number; index: number; key: string; item?: number; text: string; options: { value: string; label: string }[] };
/** Every open assumption of every window, in the order of the windows. */
export function questionsOf(doc: EstimateDoc): Question[] {
  const out: Question[] = [];
  doc.positions.forEach((p, pi) => p.smart?.assumptions.forEach((a, index) => out.push({ positionId: p.id, pi, index, key: a.key, item: a.item, text: a.text, options: a.options ?? [] })));
  return out;
}
/** «Оставить так»: the default is accepted, the question leaves the list (it is a hint of the fill, not data). */
export function dropQuestion(doc: EstimateDoc, positionId: string, index: number): void {
  const p = doc.positions.find((x) => x.id === positionId);
  if (p?.smart) p.smart.assumptions.splice(index, 1);
}

// ------------------------------------------------------------------ copy / paste (Ctrl/⌘+C, Ctrl/⌘+V)

export type Clip =
  | { t: "window"; p: PositionInput }
  | { t: "block"; b: BlockInput }
  | { t: "extra"; e: ExtraInput }
  | { t: "line"; key: LineKey; l: LineInput };
/** What is selected: a window, a product block of a window, one of its extra lines, or a line of a block. */
export type Target = { pi: number; bi?: number; ei?: number; key?: LineKey };

/** The selected thing as a clip (deep copy, so later edits do not change it). */
export function copyOf(doc: EstimateDoc, t: Target): Clip | null {
  const p = doc.positions[t.pi];
  if (!p) return null;
  if (t.bi !== undefined && t.key) { const b = p.blocks[t.bi]; return b ? { t: "line", key: t.key, l: structuredClone(b.lines[t.key]) } : null; }
  if (t.bi !== undefined) { const b = p.blocks[t.bi]; return b ? { t: "block", b: structuredClone(b) } : null; }
  if (t.ei !== undefined) { const e = p.extras[t.ei]; return e ? { t: "extra", e: structuredClone(e) } : null; }
  return { t: "window", p: structuredClone(p) };
}

/**
 * Pastes a clip next to the target: a window after the target's window, a block / extra line after the target block / line (or at
 * the end of the target window), a block line over the target line (its values; the row stays where it is). Fresh ids.
 * Returns where the pasted thing is, or null when it does not fit there.
 */
export function pasteInto(doc: EstimateDoc, t: Target | null, c: Clip): Target | null {
  const pi = t ? Math.min(t.pi, doc.positions.length - 1) : doc.positions.length - 1;
  if (c.t === "window") {
    const at = pi + 1;
    doc.positions.splice(at, 0, clonePosition(c.p));
    return { pi: at };
  }
  const p = doc.positions[pi];
  if (!p) return null;
  if (c.t === "block") {
    if (p.blocks.length >= 12) return null;
    const b = structuredClone(c.b); b.id = rid();
    const at = t?.bi !== undefined && t.pi === pi ? t.bi + 1 : p.blocks.length;
    p.blocks.splice(at, 0, b);
    return { pi, bi: at };
  }
  if (c.t === "extra") {
    if (p.extras.length >= 40) return null;
    const e = structuredClone(c.e); e.id = rid();
    const at = t?.ei !== undefined && t.pi === pi ? t.ei + 1 : p.extras.length;
    p.extras.splice(at, 0, e);
    return { pi, ei: at };
  }
  if (t?.bi === undefined || !t.key || !p.blocks[t.bi]) return null;
  // a line over a line: the values (a copied «Audums» row pasted on «Audums» of another block)
  const z = p.blocks[t.bi].lines[t.key];
  Object.assign(z, structuredClone(c.l), { sv: z.sv, fx: c.key === t.key ? c.l.fx : z.fx, qf: c.key === t.key ? c.l.qf : null });
  return { pi, bi: t.bi, key: t.key };
}

/** Removes the target (Delete on a selected row / block / window). False when it cannot be removed (a block line). */
export function removeAt(doc: EstimateDoc, t: Target): boolean {
  const p = doc.positions[t.pi];
  if (!p) return false;
  if (t.bi !== undefined && t.key) return false;
  if (t.bi !== undefined) { p.blocks.splice(t.bi, 1); return true; }
  if (t.ei !== undefined) return removeExtra(p, t.ei);
  doc.positions.splice(t.pi, 1);
  return true;
}

/**
 * Deletes an extra row of a window. A row the fill suggested is remembered as deleted (`smart.removed`): a later refill (new size,
 * a chip, the assistant) does not bring it back, and its question («Кронштейнов 8 шт… Верно?») goes with it (owner 15.12, №437).
 */
export function removeExtra(p: PositionInput, ei: number): boolean {
  const e = p.extras[ei];
  if (!e) return false;
  p.extras.splice(ei, 1);
  if (e.sv && p.smart) {
    const key = extraKey(e.sv);
    // a second row of the same kind (two cornices) still stands: only the last one of a kind marks the kind as deleted
    const left = p.extras.some((x) => x.sv && extraKey(x.sv) === key);
    if (!left) p.smart.removed = [...new Set([...(p.smart.removed ?? []), key])].slice(-40);
    const ASK: Record<string, string> = { bracket: "brackets", rail: "rail_colour" };
    const ask = e.sv.k ? ASK[e.sv.k] : undefined;
    if (ask && !left) p.smart.assumptions = p.smart.assumptions.filter((a) => a.key !== ask);
  }
  return true;
}

/** Plain text of a clip for the system clipboard (pasted into Google Sheets as rows: tab-separated). */
export function clipText(c: Clip): string {
  const n = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v).replace(".", ","));
  const m = (v: number | null | undefined) => (v === null || v === undefined ? "" : (v / 100).toFixed(2).replace(".", ","));
  const LABEL: Record<LineKey, string> = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra" };
  const line = (k: LineKey, l: LineInput) => [LABEL[k], l.name, n(l.qty), m(l.price), n(l.discount)].join("\t");
  const extra = (e: ExtraInput) => [e.name, e.variant, n(e.qty), m(e.price), n(e.discount)].join("\t");
  const block = (b: BlockInput) => (Object.keys(b.lines) as LineKey[]).map((k) => line(k, b.lines[k])).join("\n");
  if (c.t === "line") return line(c.key, c.l);
  if (c.t === "extra") return extra(c.e);
  if (c.t === "block") return block(c.b);
  return [[c.p.room, n(c.p.width), n(c.p.height), n(c.p.cornice), String(c.p.windows)].join("\t"), ...c.p.blocks.map(block), ...c.p.extras.map(extra)].join("\n");
}

// ------------------------------------------------------------------ undo / redo

/**
 * The undo stack of whole documents (they are small: tens of KB). `push(prev)` before a change; edits of the same field in a row
 * (`tag`, within `ms`) make one step, so typing a name letter by letter is undone at once. Up to `limit` steps.
 */
export class DocHistory<T> {
  private past: T[] = [];
  private future: T[] = [];
  private lastTag: string | null = null;
  private lastAt = 0;
  constructor(private limit = 100, private ms = 1500) {}
  push(prev: T, tag?: string, now = Date.now()): void {
    if (tag && tag === this.lastTag && now - this.lastAt < this.ms && this.past.length) { this.lastAt = now; this.future = []; return; }
    this.past.push(prev);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.lastTag = tag ?? null; this.lastAt = now;
  }
  undo(cur: T): T | null {
    const p = this.past.pop();
    if (p === undefined) return null;
    this.future.push(cur); this.lastTag = null;
    return p;
  }
  redo(cur: T): T | null {
    const n = this.future.pop();
    if (n === undefined) return null;
    this.past.push(cur); this.lastTag = null;
    return n;
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
}


// ------------------------------------------------------------------ «Сборка» (gathering ratio)

/** The ratios of the «Сборка» select; «Своя…» takes any other. */
export const FOLDS = [1.5, 1.7, 2, 2.5, 3] as const;
/** «1:1,7». */
export const foldText = (f: number) => `1:${String(Math.round(f * 100) / 100).replace(".", ",")}`;
/** A tape «Veids» that is only the ratio («1:2», «1:1.7»): the ratio label of the block, not a tape of its own. */
export const isRatioName = (s: string) => /^\s*1\s*:\s*\d+(?:[.,]\d+)?\s*$/.test(s);
const ratioOf = (s: string) => { const m = /1\s*:\s*(\d+(?:[.,]\d+)?)/.exec(s); return m ? Number(m[1].replace(",", ".")) : null; };

/** A block the fill suggested (its lines are numbers of the fill; a ratio change goes through the fill again). */
export const isSmartBlock = (p: PositionInput, b: BlockInput) => !!(p.smart?.input && b.lines.fabric.sv);

type InputItem = { type?: string; ratio?: number; panels?: number; rollWidth?: number; cut?: string; drops?: number };
const itemsOfInput = (p: PositionInput): InputItem[] => {
  const items = (p.smart?.input as { items?: unknown } | undefined)?.items;
  return Array.isArray(items) ? (items as InputItem[]) : [];
};
const isBlockItem = (it: InputItem) => it.type === "curtain" || it.type === "roman";

/** Index of the smart input item a block came from (the k-th curtain / roman item ↔ the k-th suggested block); null — typed by hand. */
export function itemOfBlock(p: PositionInput, bi: number): number | null {
  const b = p.blocks[bi];
  if (!b || !isSmartBlock(p, b)) return null;
  const k = p.blocks.slice(0, bi).filter((x) => x.lines.fabric.sv).length;
  let n = -1;
  const items = itemsOfInput(p);
  for (let i = 0; i < items.length; i++) if (isBlockItem(items[i]) && ++n === k) return i;
  return null;
}
/** The block of an input item (inverse of itemOfBlock). */
export function blockOfItem(p: PositionInput, item: number): number | null {
  const items = itemsOfInput(p);
  if (!items[item] || !isBlockItem(items[item])) return null;
  const k = items.slice(0, item).filter(isBlockItem).length;
  let n = -1;
  for (let i = 0; i < p.blocks.length; i++) if (p.blocks[i].lines.fabric.sv && ++n === k) return i;
  return null;
}

/**
 * The block's ratio and whether it is the default: a typed block — `fold` (null = the kind's default); a suggested one — the ratio
 * the input states (none = the fabric's / role's default, read from the fabric formula or the tape label).
 */
export function foldOf(p: PositionInput, bi: number, rules: EstimateRules): { value: number; isDefault: boolean; smart: boolean } {
  const b = p.blocks[bi];
  const k = rules.kinds[b.kind];
  const item = itemOfBlock(p, bi);
  if (item !== null) {
    const said = itemsOfInput(p)[item]?.ratio;
    const fx = b.lines.fabric.fx?.v.k;
    const value = said ?? b.fold ?? (typeof fx === "number" ? fx : null) ?? ratioOf(b.lines.tape.name) ?? k.fold;
    // a ratio said in the description that is the kind's usual one is not «changed» (tulle 1:2)
    return { value, isDefault: said === undefined || Math.abs(said - k.fold) < 1e-9, smart: true };
  }
  return { value: b.fold ?? k.fold, isDefault: b.fold === null, smart: false };
}

/** A typed block's ratio: the fold, and the tape label that only names the ratio follows it (one source of truth). */
export function setFold(b: BlockInput, fold: number | null, rules: EstimateRules): void {
  b.fold = fold;
  const f = fold ?? rules.kinds[b.kind].fold;
  if (rules.kinds[b.kind].tape && (isRatioName(b.lines.tape.name) || !b.lines.tape.name.trim())) b.lines.tape.name = `1:${String(f)}`;
}

/** «1 полотно» / «пара» / «6 полотен по 1,40 м» of a curtain block, from what the fill knows. */
export function panelsOf(p: PositionInput, bi: number): { panels: number | null; drops: number | null; roll: number | null } {
  const b = p.blocks[bi];
  const item = itemOfBlock(p, bi);
  const it = item !== null ? itemsOfInput(p)[item] : undefined;
  const fx = b?.lines.fabric.fx;
  // cut by height: «({H} + {d}) × {n}» — n drops of the tape formula «{n} × {rw}»
  const tfx = b?.lines.tape.fx;
  const drops = tfx && /\{n\} × \{rw\}/.test(tfx.t) ? tfx.v.n ?? null : fx && /× \{n\}/.test(fx.t) && /\{H\}/.test(fx.t) ? fx.v.n ?? null : null;
  const roll = tfx && /\{rw\}/.test(tfx.t) ? tfx.v.rw ?? null : it?.rollWidth ?? null;
  return { panels: it?.panels ?? null, drops, roll };
}

// ------------------------------------------------------------------ numbers as shown

/** Metres with 2 decimals («20,79»), pieces without trailing zeros («56,7», «8»). Exact values stay in the document. */
export function qtyText(n: number | null | undefined, metres: boolean): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  if (metres) return (Math.round(n * 100 + (n >= 0 ? 1e-9 : -1e-9)) / 100).toFixed(2).replace(".", ",");
  return String(Math.round(n * 100) / 100).replace(".", ",");
}
/** A unit that is measured in metres. */
export const isMetres = (unit: string) => /^(m|м)(?![²2\p{L}])/u.test(unit.trim()) || /строчк/u.test(unit);

/** Any row of the window with a discount (the «Atlaide» column is shown only then). */
export function hasRowDiscount(pr: PositionResult | undefined, p: PositionInput): boolean {
  return !!pr && (pr.blocks.some((b) => b.lines.some((l) => l.discount > 0)) || p.extras.some((e) => e.discount > 0));
}

// ------------------------------------------------------------------ questions ↔ rows

/** `data-row` of a window's size row, a block line, an extra, the montage. */
export const rowKey = {
  window: (p: Pick<PositionInput, "id">) => `${p.id}:w`,
  line: (p: Pick<PositionInput, "id">, b: Pick<BlockInput, "id">, key: LineKey) => `${p.id}:${b.id}:${key}`,
  extra: (p: Pick<PositionInput, "id">, e: Pick<ExtraInput, "id">) => `${p.id}:e:${e.id}`,
  montage: (p: Pick<PositionInput, "id">) => `${p.id}:m`,
};

const Q_LINE: Record<string, LineKey> = { ratio: "fabric", panels: "fabric", cut: "fabric", fabric_name: "fabric", cut_missing: "fabric", no_size: "fabric", tape_add: "tape", tape_place: "tape", tape_price: "tape", tape_work: "tape", roman_rate: "work" };
const Q_EXTRA: Record<string, string> = { brackets: "bracket", rail_colour: "rail", blind_fabric: "blind", blind_price: "blind", blind_colour: "blind", blind_system: "blind" };

/** The row a question is about (a block line, an extra, the montage, the window), or null (delivery: the bar). */
export function questionRow(doc: EstimateDoc, q: Pick<Question, "positionId" | "key" | "item">): string | null {
  const p = doc.positions.find((x) => x.id === q.positionId);
  if (!p) return null;
  if (q.key.startsWith("montage")) return rowKey.montage(p);
  if (q.key.startsWith("delivery")) return null;
  if (q.item !== undefined) {
    const bi = blockOfItem(p, q.item);
    if (bi !== null) return rowKey.line(p, p.blocks[bi], Q_LINE[q.key] ?? "fabric");
    const kind = Q_EXTRA[q.key] ?? (q.key === "no_size" ? "rail" : null);
    if (kind) {
      // the k-th item of this kind ↔ the k-th row of this kind
      const items = itemsOfInput(p);
      const type = items[q.item]?.type;
      const nth = items.slice(0, q.item).filter((x) => x.type === type).length;
      const rows = p.extras.filter((e) => e.sv?.k === kind);
      const e = rows[Math.min(nth, rows.length - 1)];
      if (e) return rowKey.extra(p, e);
    }
  }
  return rowKey.window(p);
}

/** The row a calculation warning is about (the fabric line without a price, the montage, the window), or null (delivery / no windows: the bar). */
export function warningRow(doc: EstimateDoc, w: Pick<Warning, "code" | "positionId" | "blockId">): string | null {
  const p = doc.positions.find((x) => x.id === w.positionId);
  if (!p) return null;
  if (w.code === "blinds_min") return rowKey.montage(p);
  const b = w.blockId ? p.blocks.find((x) => x.id === w.blockId) : undefined;
  if (w.code === "no_price" && b) return rowKey.line(p, b, "fabric");
  return rowKey.window(p);
}

/** Open questions by row (the amber dot of a row). */
export function questionsByRow(doc: EstimateDoc): Map<string, Question[]> {
  const out = new Map<string, Question[]>();
  for (const q of questionsOf(doc)) {
    const r = questionRow(doc, q);
    if (!r) continue;
    out.set(r, [...(out.get(r) ?? []), q]);
  }
  return out;
}

/** «Подтвердить все»: every default is accepted. */
export function confirmAll(doc: EstimateDoc): number {
  let n = 0;
  for (const p of doc.positions) if (p.smart?.assumptions.length) { n += p.smart.assumptions.length; p.smart.assumptions = []; }
  return n;
}

/** A question as a question: «Кронштейнов взято 8 шт на 3.78 м — проверьте» → «Кронштейнов 8 шт на 3,78 м. Верно?». */
export function questionText(text: string): string {
  return text.replace(/\s+взято\s+/u, " ").replace(/\s*[—-]\s*проверьте\.?\s*$/u, ". Верно?").replace(/(\d)\.(\d)/g, "$1,$2"); // lint-copy-allow
}

// ------------------------------------------------------------------ what a recalculation changed (highlight for ~3 s)

/**
 * Cells whose shown value changed between two versions of the document: `<data-row>#q|p|t` (quantity, price, sum) of block lines,
 * extras and the montage, `#w|h|c|n` of the window size. Rows are matched by id, a refilled block / row by its kind and order.
 */
export function changedCells(a: EstimateDoc, b: EstimateDoc, ra: EstimateResult, rb: EstimateResult): { cells: Set<string>; rows: number } {
  const cells = new Set<string>();
  const rows = new Set<string>();
  const mark = (row: string, c: string) => { cells.add(`${row}#${c}`); rows.add(row); };
  const near = (x: number | null | undefined, y: number | null | undefined) => Math.abs((x ?? 0) - (y ?? 0)) < 1e-9;
  b.positions.forEach((p, j) => {
    const i = a.positions.findIndex((x) => x.id === p.id);
    const pr = rb.positions[j];
    if (!pr) return;
    if (i < 0) { mark(rowKey.window(p), "w"); return; }
    const o = a.positions[i], or = ra.positions[i];
    const w = rowKey.window(p);
    if (!near(o.width, p.width)) mark(w, "w");
    if (!near(o.height, p.height)) mark(w, "h");
    if (!near(o.cornice, p.cornice)) mark(w, "c");
    if (o.windows !== p.windows) mark(w, "n");
    const nthOf = (list: BlockInput[], k: number) => list.slice(0, k).filter((x) => x.kind === list[k].kind).length;
    p.blocks.forEach((blk, bi) => {
      let oi = o.blocks.findIndex((x) => x.id === blk.id);
      if (oi < 0) { const nth = nthOf(p.blocks, bi); oi = o.blocks.findIndex((x, k) => x.kind === blk.kind && nthOf(o.blocks, k) === nth); }
      const bl = pr.blocks[bi], ol = oi >= 0 ? or?.blocks[oi] : undefined;
      for (const l of bl?.lines ?? []) {
        const row = rowKey.line(p, blk, l.key);
        const x = ol?.lines.find((y) => y.key === l.key);
        if (!x) { if (l.total) mark(row, "t"); continue; }
        if (!near(x.qty, l.qty)) mark(row, "q");
        if (x.price !== l.price) mark(row, "p");
        if (x.total !== l.total) mark(row, "t");
      }
    });
    const key = (e: ExtraInput) => (e.sv ? extraKey(e.sv) : `h:${e.name}|${e.variant}`);
    const used = new Set<number>();
    p.extras.forEach((e, ei) => {
      let oi = o.extras.findIndex((x, k) => !used.has(k) && x.id === e.id);
      if (oi < 0) oi = o.extras.findIndex((x, k) => !used.has(k) && key(x) === key(e));
      const row = rowKey.extra(p, e);
      const er = pr.extras[ei];
      if (oi < 0) { mark(row, "t"); return; }
      used.add(oi);
      const ox = or?.extras[oi];
      if (!near(ox?.qty, er?.qty)) mark(row, "q");
      if (o.extras[oi].price !== e.price) mark(row, "p");
      if (ox?.total !== er?.total) mark(row, "t");
    });
    if ((or?.montage ?? 0) !== pr.montage) mark(rowKey.montage(p), "t");
  });
  return { cells, rows: rows.size };
}

// ------------------------------------------------------------------ quick rows («+ строка» of a product table)

/** Rows the sheet adds to a window most often (owner's sheets: tiebacks, wall hooks, tassels). The price comes from this estimate or the price list. */
export const QUICK_ROWS = [
  { name: "Atsēji", variant: "", unit: "gab.", qty: 2, find: /^atsēj|^atsej/iu },
  { name: "Āķi sienas", variant: "", unit: "gab.", qty: 2, find: /^āķ|^ak.*sien/iu },
  { name: "Kistes", variant: "", unit: "gab.", qty: 2, find: /^kist|^bārkst/iu },
] as const;

/** The price of a quick row: the same row elsewhere in this estimate, else null (the caller asks the price list). */
export function priceInDoc(doc: EstimateDoc, re: RegExp): { price: number; variant: string; unit: string } | null {
  for (const p of doc.positions) for (const e of p.extras) if (re.test(e.name.trim()) && e.price > 0) return { price: e.price, variant: e.variant, unit: e.unit };
  return null;
}

