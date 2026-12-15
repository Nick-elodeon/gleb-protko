/**
 * The keyboard grid of the estimate editor, like a sheet: every cell input carries `data-row` (rows in page order) and `data-col`
 * (0 Nosaukums · 1 Veids · 2 Skaits · 3 Cena · 4 Atlaide). Tab / Shift+Tab go along the row and wrap to the next / previous row,
 * Enter and ↑ ↓ go to the same column of the next / previous row (the nearest column when that row has no such cell), ← → move
 * inside the row when the caret is at the edge of the text.
 */
export type Dir = "next" | "prev" | "up" | "down" | "left" | "right";

type Cell = { el: HTMLElement; row: string; col: number };

function cellsOf(root: HTMLElement): { rows: string[]; byRow: Map<string, Cell[]> } {
  const rows: string[] = [];
  const byRow = new Map<string, Cell[]>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-row][data-col]")) {
    if ((el as HTMLInputElement).disabled || el.closest("[hidden]")) continue;
    const row = el.dataset.row!, col = Number(el.dataset.col);
    if (!byRow.has(row)) { byRow.set(row, []); rows.push(row); }
    byRow.get(row)!.push({ el, row, col });
  }
  for (const l of byRow.values()) l.sort((a, b) => a.col - b.col);
  return { rows, byRow };
}

const nearest = (cells: Cell[], col: number) => cells.reduce((best, c) => (Math.abs(c.col - col) < Math.abs(best.col - col) || (Math.abs(c.col - col) === Math.abs(best.col - col) && c.col < best.col) ? c : best), cells[0]);

/** The cell to go to from `from`, or null at the edge of the grid. */
export function gridTarget(root: HTMLElement, from: HTMLElement, dir: Dir): HTMLElement | null {
  const { rows, byRow } = cellsOf(root);
  const row = from.dataset.row, col = Number(from.dataset.col);
  if (!row || !byRow.has(row)) return null;
  const cells = byRow.get(row)!;
  const i = cells.findIndex((c) => c.el === from);
  const r = rows.indexOf(row);
  if (dir === "right") return cells[i + 1]?.el ?? null;
  if (dir === "left") return i > 0 ? cells[i - 1].el : null;
  if (dir === "next") return cells[i + 1]?.el ?? (rows[r + 1] ? byRow.get(rows[r + 1])![0].el : null);
  if (dir === "prev") { if (i > 0) return cells[i - 1].el; const p = rows[r - 1] ? byRow.get(rows[r - 1])! : null; return p ? p[p.length - 1].el : null; }
  const next = rows[dir === "down" ? r + 1 : r - 1];
  return next ? nearest(byRow.get(next)!, col).el : null;
}

/** ← → leave the cell only when the caret is at that edge (or the whole text is selected, as right after moving in). */
export function atEdge(el: HTMLElement, dir: "left" | "right"): boolean {
  const i = el as HTMLInputElement;
  if (typeof i.selectionStart !== "number" || i.selectionStart === null) return true;
  const len = i.value.length, s = i.selectionStart, e = i.selectionEnd ?? s;
  if (s === 0 && e === len) return true;
  return dir === "left" ? s === 0 && e === 0 : s === len && e === len;
}

/** Focus a cell and select its text (typing replaces it, as in a sheet); keep it in view. */
export function focusCell(el: HTMLElement | null): boolean {
  if (!el) return false;
  el.focus({ preventScroll: false });
  (el as HTMLInputElement).select?.();
  el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  return true;
}
