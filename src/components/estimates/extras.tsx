"use client";
/**
 * «Papildus pakalpojumi» under the windows: only what belongs to the whole estimate — measurement, designer visit, supplier transport —
 * and «Stāvu skaits». Rails, brackets, hooks, tiebacks and the montage of a window live in that window («Карниз и монтаж»).
 * ✕ (on hover) or Delete removes a line, Ctrl/⌘+Z brings it back.
 */
import { fmtMoney } from "@/lib/money";
import type { EstimateDoc } from "@/lib/estimates/types";
import { NumCell, TextCell } from "./fields";
import { RowDel } from "./window-block";
import { transportOf, TRANSPORT_SUPPLIER_NAME } from "@/lib/suppliers/transport";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });

export function ExtrasSection({ doc, ro, setDoc }: { doc: EstimateDoc; ro: boolean; setDoc: (fn: (d: EstimateDoc) => void) => void }) {
  return (
    <section aria-labelledby="est-extras-h" className="rounded-2xl border border-line bg-white px-4 pb-3 pt-3.5">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2.5">
        <h2 id="est-extras-h" className="text-body font-semibold">Papildus pakalpojumi</h2>
        <span className="text-small text-muted">{t("estimates.extras.sub")}</span>
      </div>
      <table className="w-full table-fixed border-collapse text-small">
        <colgroup><col style={{ width: "60%" }} /><col style={{ width: "22%" }} /><col style={{ width: "14%" }} />{!ro && <col style={{ width: "4%" }} />}</colgroup>
        {doc.fees.length > 0 && (
          <thead><tr className="text-left text-micro text-muted"><th className="px-2 py-1.5 font-medium">Nosaukums</th><th className="px-2 text-right font-medium">Cena, €</th><th className="px-2 text-right font-medium">Kopā, €</th>{!ro && <th />}</tr></thead>
        )}
        <tbody>
          {doc.fees.map((f, i) => (
            <tr key={i} className="group border-t border-line/70">
              <td className="px-0.5 py-0.5"><TextCell grid={{ row: `fee:${i}`, col: 0 }} label={t("estimates.ui.feeName")} disabled={ro} value={f.name} placeholder={t("estimates.ui.feeExample")} onChange={(v) => setDoc((d) => { d.fees[i].name = v; })} />
                {(() => { const s = transportOf(f); return s ? <span className="block px-2 text-micro text-muted" data-fee-supplier={s}>{t("estpdf.feeSupplier", { name: TRANSPORT_SUPPLIER_NAME[s] })}</span> : null; })()}</td>
              <td className="px-0.5"><NumCell grid={{ row: `fee:${i}`, col: 3 }} label={t("estimates.ui.feePrice")} bar={`Papildus pakalpojumi · ${f.name.trim() || "—"} · Cena`} money disabled={ro} value={f.price} onChange={(v) => setDoc((d) => { d.fees[i].price = v ?? 0; })} /></td>
              <td className="px-2 text-right font-medium tabular-nums">{eur(f.price)}</td>
              {!ro && <td className="text-center"><RowDel onRemove={() => setDoc((d) => { d.fees.splice(i, 1); })} /></td>}
            </tr>
          ))}
          <tr className="border-t border-line/70">
            <td colSpan={ro ? 3 : 4} className="px-1 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {!ro && doc.fees.length < 6 && <button type="button" className="min-h-8 rounded-md px-2 text-small text-ink-2 hover:bg-stone hover:text-ink" onClick={() => setDoc((d) => { d.fees.push({ name: "", price: 0 }); })}>+ {t("estimates.ui.addFee")}</button>}
                {!ro && doc.fees.length >= 6 && <span className="text-small text-muted" data-limit="fees">{t("estuxe.fees.max", { n: 6 })}</span>}
                <span className="flex-1" />
                <label className="flex items-center gap-2 text-small text-muted" title={t("estimates.ui.floorsHint")}>Stāvu skaits
                  <span className="w-16"><NumCell look="box" label={t("estimates.ui.floors")} disabled={ro} value={doc.floors} required={1} min={1} max={50} onChange={(v) => setDoc((d) => { d.floors = Math.max(1, Math.round(v ?? 1)); })} /></span>
                </label>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
