/**
 * The estimate editor's pure helpers (owner 15.12, the page rebuilt for a person who did estimates in Google Sheets «Tāme»):
 * product kind filled from the lines, the open questions, copy / paste of rows and windows, undo / redo, the keyboard grid,
 * and the client's PDF without the payments table.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { calcEstimate } from "@/lib/estimates/calc";
import { autoKind, clipText, copyOf, DocHistory, dropQuestion, isBlindExtra, isEmptyDoc, pasteInto, questionsOf, removeAt, syncKinds } from "@/lib/estimates/ui";
import { gridTarget, atEdge } from "@/components/estimates/grid";
import type { EstimateDoc } from "@/lib/estimates/types";

const doc2 = (): EstimateDoc => {
  const d = newDoc({ number: "437" });
  d.positions = [
    newPosition({ room: "Viesistaba", width: 3.78, height: 2.494, blocks: [newBlock("tulle", { fabric: "Serim 28" }), newBlock("curtain", { fabric: "MV 2282" })], extras: [newExtra({ name: "Sliedes", qty: 7.56, unit: "m", price: 2000, rail: true })] }),
    newPosition({ room: "Viesistaba", width: 2.98, height: 2.79, blocks: [newBlock("tulle", { fabric: "Serim 28" })] }),
  ];
  return d;
};

describe("product kind of a window follows its lines", () => {
  it("Aizkari / Romiešu aizkari / Žalūzijas and their combinations", () => {
    expect(autoKind(newPosition())).toBe("Aizkari");
    expect(autoKind(newPosition({ blocks: [newBlock("roman")] }))).toBe("Romiešu aizkari");
    expect(autoKind(newPosition({ blocks: [], extras: [newExtra({ name: "Rullo žalūzijas" })] }))).toBe("Žalūzijas");
    expect(autoKind(newPosition({ extras: [newExtra({ name: "Kronšteini" }), newExtra({ name: "Plisē" })] }))).toBe("Aizkari, žalūzijas");
    expect(autoKind(newPosition({ blocks: [], extras: [] }))).toBe("");
    expect(isBlindExtra({ name: "X", variant: "", supplier: { supplier: "zaluzi" } as never })).toBe(true);
    expect(isBlindExtra({ name: "Sliedes", variant: "KS", supplier: null })).toBe(false);
  });
  it("an automatic kind follows; a typed one stays", () => {
    const before = doc2();
    const after = structuredClone(before);
    after.positions[0].extras.push(newExtra({ name: "Žalūzijas plisē" }));
    after.positions[1].productType = "Mans teksts";
    after.positions[1].extras.push(newExtra({ name: "Rullo" }));
    syncKinds(before, after);
    expect(after.positions[0].productType).toBe("Aizkari, žalūzijas");
    expect(after.positions[1].productType).toBe("Mans teksts");
    // an empty kind is filled
    const b2 = doc2(); b2.positions[1].productType = "";
    const a2 = structuredClone(b2); a2.positions[1].blocks.push(newBlock("roman"));
    syncKinds(b2, a2);
    expect(a2.positions[1].productType).toBe("Aizkari, romiešu aizkari");
  });
  it("an untouched sheet is empty (the assistant opens by itself)", () => {
    expect(isEmptyDoc(newDoc())).toBe(true);
    expect(isEmptyDoc(doc2())).toBe(false);
  });
});

describe("questions of the fill", () => {
  it("all windows' assumptions in order; «Оставить так» removes one", () => {
    const d = doc2();
    d.positions[0].smart = { input: {}, assumptions: [{ key: "brackets", text: "Кронштейнов 8 — хватит?", options: [{ value: "8", label: "Да, 8" }] }, { key: "ratio", item: 1, text: "Лента 1:1,7?", options: [] }] };
    d.positions[1].smart = { input: {}, assumptions: [{ key: "montage_curtains", text: "Монтаж с новым карнизом?" }] };
    const qs = questionsOf(d);
    expect(qs.map((q) => [q.pi, q.key])).toEqual([[0, "brackets"], [0, "ratio"], [1, "montage_curtains"]]);
    expect(qs[1].item).toBe(1);
    dropQuestion(d, d.positions[0].id, 0);
    expect(questionsOf(d).map((q) => q.key)).toEqual(["ratio", "montage_curtains"]);
  });
});

describe("copy / paste / delete", () => {
  it("a window is pasted after the target window with fresh ids (duplicate window)", () => {
    const d = doc2();
    const c = copyOf(d, { pi: 0 })!;
    expect(c.t).toBe("window");
    const at = pasteInto(d, { pi: 0 }, c)!;
    expect(at).toEqual({ pi: 1 });
    expect(d.positions).toHaveLength(3);
    expect(d.positions[1].width).toBe(3.78);
    expect(d.positions[1].id).not.toBe(d.positions[0].id);
    expect(d.positions[1].blocks[0].id).not.toBe(d.positions[0].blocks[0].id);
    expect(d.positions[1].extras[0].id).not.toBe(d.positions[0].extras[0].id);
    // the copy does not follow later edits of the source
    d.positions[0].width = 9;
    expect(d.positions[1].width).toBe(3.78);
  });
  it("a block and an extra row go next to the target in the target window; a line pastes its values", () => {
    const d = doc2();
    const block = copyOf(d, { pi: 0, bi: 1 })!;
    expect(pasteInto(d, { pi: 1, bi: 0 }, block)).toEqual({ pi: 1, bi: 1 });
    expect(d.positions[1].blocks.map((b) => b.lines.fabric.name)).toEqual(["Serim 28", "MV 2282"]);
    const extra = copyOf(d, { pi: 0, ei: 0 })!;
    expect(pasteInto(d, { pi: 1 }, extra)).toEqual({ pi: 1, ei: 0 });
    expect(d.positions[1].extras[0]).toMatchObject({ name: "Sliedes", qty: 7.56 });
    d.positions[0].blocks[0].lines.fabric.qty = 7.8; d.positions[0].blocks[0].lines.fabric.price = 2500;
    const line = copyOf(d, { pi: 0, bi: 0, key: "fabric" })!;
    expect(pasteInto(d, { pi: 1, bi: 0, key: "fabric" }, line)).toEqual({ pi: 1, bi: 0, key: "fabric" });
    expect(d.positions[1].blocks[0].lines.fabric).toMatchObject({ qty: 7.8, price: 2500 });
    // a line has nowhere to go without a target line
    expect(pasteInto(d, { pi: 1 }, line)).toBeNull();
  });
  it("delete removes a window / block / extra, never a block line", () => {
    const d = doc2();
    expect(removeAt(d, { pi: 0, bi: 0, key: "work" })).toBe(false);
    expect(removeAt(d, { pi: 0, ei: 0 })).toBe(true);
    expect(d.positions[0].extras).toHaveLength(0);
    expect(removeAt(d, { pi: 0, bi: 1 })).toBe(true);
    expect(d.positions[0].blocks).toHaveLength(1);
    expect(removeAt(d, { pi: 1 })).toBe(true);
    expect(d.positions).toHaveLength(1);
  });
  it("the clipboard text pastes into Google Sheets as tab-separated rows", () => {
    const d = doc2();
    d.positions[0].blocks[0].lines.fabric.qty = 7.8; d.positions[0].blocks[0].lines.fabric.price = 2500;
    expect(clipText(copyOf(d, { pi: 0, bi: 0, key: "fabric" })!)).toBe("Audums\tSerim 28\t7,8\t25,00\t");
    expect(clipText(copyOf(d, { pi: 0, ei: 0 })!)).toBe("Sliedes\t\t7,56\t20,00\t0");
    expect(clipText(copyOf(d, { pi: 0 })!).split("\n")[0]).toBe("Viesistaba\t3,78\t2,494\t\t1");
  });
});

describe("undo / redo stack", () => {
  it("steps back and forward; a new change clears redo", () => {
    const h = new DocHistory<number>();
    h.push(1, undefined, 0); h.push(2, undefined, 10);
    expect(h.undo(3)).toBe(2);
    expect(h.undo(2)).toBe(1);
    expect(h.undo(1)).toBeNull();
    expect(h.redo(1)).toBe(2);
    expect(h.canRedo).toBe(true);
    h.push(2, undefined, 20);
    expect(h.canRedo).toBe(false);
  });
  it("edits of one field in a row make one step; another field or a pause makes a new one", () => {
    const h = new DocHistory<string>(100, 1500);
    h.push("a", "name", 0); h.push("ab", "name", 500); h.push("abc", "name", 900);
    expect(h.undo("abcd")).toBe("a");
    expect(h.canUndo).toBe(false);
    h.push("x", "name", 10_000); h.push("y", "price", 10_100); h.push("z", "price", 20_000);
    expect(h.undo("w")).toBe("z");
    expect(h.undo("z")).toBe("y");
  });
  it("keeps at most `limit` steps", () => {
    const h = new DocHistory<number>(3);
    for (let i = 0; i < 10; i++) h.push(i, undefined, i * 10_000);
    expect([h.undo(10), h.undo(9), h.undo(8), h.undo(7)]).toEqual([9, 8, 7, null]);
  });
});

describe("keyboard grid", () => {
  // a tiny stand-in for the page: cells with data-row / data-col in page order
  const cell = (row: string, col: number, disabled = false) => ({ dataset: { row, col: String(col) }, disabled, closest: () => null }) as unknown as HTMLElement;
  const cells = [cell("w", 2), cell("w", 3), cell("a", 1), cell("a", 2), cell("a", 3), cell("a", 4), cell("b", 0), cell("b", 1), cell("b", 2, true), cell("b", 3), cell("m", 3)];
  const root = { querySelectorAll: () => cells } as unknown as HTMLElement;
  it("Tab goes along the row and wraps; Shift+Tab back", () => {
    expect(gridTarget(root, cells[1], "next")).toBe(cells[2]);
    expect(gridTarget(root, cells[5], "next")).toBe(cells[6]);
    expect(gridTarget(root, cells[2], "prev")).toBe(cells[1]);
    expect(gridTarget(root, cells[10], "next")).toBeNull();
  });
  it("Enter / ↓ go to the same column of the next row, the nearest when it has none; disabled cells are skipped", () => {
    expect(gridTarget(root, cells[3], "down")).toBe(cells[7]); // col 2 is disabled in row b → nearest col 1
    expect(gridTarget(root, cells[4], "down")).toBe(cells[9]);
    expect(gridTarget(root, cells[9], "down")).toBe(cells[10]);
    expect(gridTarget(root, cells[10], "up")).toBe(cells[9]);
    expect(gridTarget(root, cells[0], "up")).toBeNull();
    expect(gridTarget(root, cells[2], "left")).toBeNull();
    expect(gridTarget(root, cells[2], "right")).toBe(cells[3]);
  });
  it("← → leave a cell only at the edge of its text", () => {
    const input = (value: string, s: number, e: number) => ({ value, selectionStart: s, selectionEnd: e }) as unknown as HTMLElement;
    expect(atEdge(input("12,5", 0, 4), "right")).toBe(true);
    expect(atEdge(input("12,5", 2, 2), "right")).toBe(false);
    expect(atEdge(input("12,5", 4, 4), "right")).toBe(true);
    expect(atEdge(input("12,5", 0, 0), "left")).toBe(true);
  });
});

describe("client PDF", () => {
  it("has no payments table (office only); notes are printed", async () => {
    const { renderEstimatePdf, SHEET_COMPANY } = await import("@/lib/estimates/pdf");
    const d = doc2();
    d.notes = "Piezīme klientam: audumi pasūtīti";
    d.payments = [{ label: "Priekšapmaksa", date: "2026-12-15", amount: 50000 }, { label: "Kārtējais maksājums", date: "", amount: null }, { label: "Norēķinu datums", date: "", amount: null }];
    const r = calcEstimate(d, DEFAULT_RULES, []);
    const dir = mkdtempSync(join(tmpdir(), "est-pay-"));
    for (const lang of ["lv", "ru", "en"] as const) {
      const buf = renderEstimatePdf(d, r, { company: SHEET_COMPANY, lang });
      expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
      const file = join(dir, `${lang}.pdf`);
      writeFileSync(file, buf);
      let txt: string;
      try { txt = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }); } catch { continue; } // no pdftotext here: the render still holds
      expect(txt).not.toMatch(/Priekšapmaksa|Kārtējais maksājums|Norēķinu datums|Atlikums|Предоплата|Остаток|Prepayment|Balance, EUR/);
      expect(txt).toContain("Piezīme klientam");
    }
  });
});
