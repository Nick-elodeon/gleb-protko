/**
 * What stands between the estimate and the client's PDF (audit 16.12). Pure (browser and tests).
 *
 * - «Нет цены»: every row the PDF would print (quantity > 0) with a price of 0 — a product line of any block, a row of «Карниз и
 *   монтаж», not only the fabric the calculator warns about; plus the delivery «вручную» without a price. These BLOCK the download:
 *   the client must never get «0,00 €» lines. Each carries its row (`data-row`) so «Показать» can scroll to it.
 * - The rest (open questions of the fill, no size, blinds montage minimum) only ask before the download.
 *
 * One number everywhere: the rail badge, the «Вопросы» panel title and the question before the download all count
 * `questionsOf(doc) + checkWarnings(doc, r)`.
 */
import type { EstimateResult, Warning } from "./calc";
import type { EstimateDoc } from "./types";
import { questionsOf, rowKey } from "./ui";

/** A warning of the check; `row` — the `data-row` of the line it is about. */
export type CheckWarning = Warning & { row?: string };

/** Rows the PDF would print with 0,00 € (quantity > 0, price 0), in the order of the estimate. */
export function missingPrices(doc: EstimateDoc, r: EstimateResult): CheckWarning[] {
  const out: CheckWarning[] = [];
  doc.positions.forEach((p, pi) => {
    const pr = r.positions[pi];
    if (!pr) return;
    p.blocks.forEach((b, bi) => {
      for (const l of pr.blocks[bi]?.lines ?? []) {
        if (l.qty > 0 && l.price === 0 && l.total === 0) out.push({ code: "no_price", positionId: p.id, blockId: b.id, text: l.name, row: rowKey.line(p, b, l.key) });
      }
    });
    p.extras.forEach((e, ei) => {
      const x = pr.extras[ei];
      if (x && x.qty > 0 && e.price === 0 && x.total === 0) out.push({ code: "no_price", positionId: p.id, text: [e.name.trim(), e.variant.trim()].filter(Boolean).join(" "), row: rowKey.extra(p, e) });
    });
  });
  return out;
}

/** The calculator's warnings with «нет цены» for every printed row (not only the fabric). */
export function checkWarnings(doc: EstimateDoc, r: EstimateResult): CheckWarning[] {
  const miss = missingPrices(doc, r);
  const rest = r.warnings.filter((w) => w.code !== "no_price");
  const delivery = rest.filter((w) => w.code === "delivery_manual");
  return [...miss, ...delivery, ...rest.filter((w) => w.code !== "delivery_manual")];
}

/** What blocks the download: rows without a price and the delivery without a price. */
export const pdfBlockers = (ws: CheckWarning[]): CheckWarning[] => ws.filter((w) => w.code === "no_price" || w.code === "delivery_manual");

/** The one number of «Вопросы»: open questions + warnings. */
export const checkCount = (doc: EstimateDoc, r: EstimateResult): number => questionsOf(doc).length + checkWarnings(doc, r).length;
