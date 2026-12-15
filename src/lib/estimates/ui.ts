/**
 * Pure helpers of the estimate editor (no React, no DOM): what counts as a blind row, the product kind of a window filled from its
 * lines, the open questions of the smart fill, copy / paste of rows, blocks and windows, and the undo / redo stack of documents.
 * Kept here so they are tested without a browser (tests/estimates-ui.test.ts).
 */
import { clonePosition, rid } from "./blank";
import type { BlockInput, EstimateDoc, ExtraInput, LineInput, LineKey, PositionInput } from "./types";

/** A line that is a blind (the same words as the smart fill): shown in the window's «Žalūzijas» block, priced from a supplier. */
export const looksLikeBlind = (s: string) => /žalūz|жалюз|rullo|рулон|plis|плисс|kaset|кассет|rolet|tīkl|москит/iu.test(s);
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
  if (t.ei !== undefined) { p.extras.splice(t.ei, 1); return true; }
  doc.positions.splice(t.pi, 1);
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
