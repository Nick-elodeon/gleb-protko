"use client";
/**
 * «Papildus pakalpojumi» under the windows: rails, brackets, hooks, tiebacks and the montage of each window (grouped by window when
 * there are several), then the lines of the whole estimate (measurement, designer visit, supplier transport) and «Stāvu skaits».
 * Same columns as the product tables; ✕ or Delete removes a line, Ctrl/⌘+Z brings it back.
 */
import clsx from "clsx";
import { fmtMoney } from "@/lib/money";
import type { EstimateResult } from "@/lib/estimates/calc";
import { originalFx } from "@/lib/estimates/formula";
import type { EstimateDoc, ExtraInput, PositionInput } from "@/lib/estimates/types";
import { isBlindExtra, windowTitle, type Target } from "@/lib/estimates/ui";
import { NumCell, TextCell } from "./fields";
import { Cols, Head, RowDel } from "./window-block";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const UNITS = ["gab.", "m", "m²", "kompl."];

export function ExtrasSection({ doc, r, ro, sel, setPos, setDoc, select, pickExtra, addExtra, addRail }: {
  doc: EstimateDoc; r: EstimateResult; ro: boolean; sel: Target | null;
  setPos: (pi: number, fn: (p: PositionInput) => void, tag?: string) => void;
  setDoc: (fn: (d: EstimateDoc) => void) => void;
  select: (t: Target) => void;
  pickExtra: (e: ExtraInput, name: string) => void;
  addExtra: (pi: number) => void;
  addRail: (pi: number) => void;
}) {
  const many = doc.positions.length > 1;
  return (
    <section aria-labelledby="est-extras-h" className="rounded-2xl border border-line bg-white px-4 pb-3 pt-3.5">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2.5">
        <h2 id="est-extras-h" className="text-body font-semibold">Papildus pakalpojumi</h2>
        <span className="text-small text-muted">{t("estimates.extras.sub")}</span>
      </div>
      <table className="w-full table-fixed border-collapse text-small">
        <Cols del={!ro} /><Head del={!ro} />
        {doc.positions.map((p, pi) => {
          const pr = r.positions[pi];
          if (!pr) return null;
          const rows = p.extras.map((e, ei) => ({ e, ei })).filter(({ e }) => !isBlindExtra(e));
          const set = (fn: (x: PositionInput) => void, tag?: string) => setPos(pi, fn, tag);
          return (
            <tbody key={p.id} className="border-t border-line">
              {many && (
                <tr><td colSpan={ro ? 6 : 7} className="px-2 pb-0.5 pt-2.5 text-micro font-semibold text-muted">{windowTitle(pi)}{p.room ? ` · ${p.room}` : ""}{pr.windows > 1 ? ` · × ${pr.windows}` : ""}</td></tr>
              )}
              {rows.map(({ e, ei }) => {
                const er = pr.extras[ei];
                const row = `${p.id}:e:${e.id}`;
                const isSel = !!sel && sel.pi === pi && sel.ei === ei && sel.bi === undefined;
                return (
                  <tr key={e.id} className={clsx("border-t border-line/70", isSel && "bg-ink/[0.04]")}>
                    <td className="px-0.5 py-0.5"><TextCell grid={{ row, col: 0 }} label="Nosaukums" list="est-extras" disabled={ro} value={e.name} onChange={(v) => set((x) => pickExtra(x.extras[ei], v))} /></td>
                    <td className="px-0.5"><TextCell grid={{ row, col: 1 }} label="Veids" disabled={ro} value={e.variant} onChange={(v) => set((x) => { x.extras[ei].variant = v; })} /></td>
                    <td className="px-0.5">
                      <span className="flex items-center">
                        <NumCell grid={{ row, col: 2 }} title={e.name || "Skaits"} why={e.why} label="Skaits" disabled={ro} value={e.qty} auto={e.sv?.qty ?? er?.qtyAuto ?? undefined}
                          onChange={(v) => set((x) => { x.extras[ei].qty = v; })} f={er?.f} shown={er?.qty}
                          onFormula={(v, qf) => set((x) => { x.extras[ei].qty = v; x.extras[ei].qf = qf; })}
                          onFx={(fx, v) => set((x) => { x.extras[ei].qty = v; x.extras[ei].fx = fx; x.extras[ei].qf = null; })}
                          onReset={e.sv ? () => set((x) => { const z = x.extras[ei]; z.qty = z.sv!.qty; z.qf = null; z.fx = originalFx(z.fx); }) : undefined} />
                        <select aria-label={t("estimates.ui.unit")} disabled={ro} value={e.unit} onChange={(ev) => set((x) => { x.extras[ei].unit = ev.target.value; })}
                          className="w-12 shrink-0 cursor-pointer appearance-none rounded-md border border-transparent bg-transparent px-1 py-1 text-micro text-muted hover:border-line focus:border-ink focus:outline-none">
                          {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                        </select>
                      </span>
                    </td>
                    <td className="px-0.5"><NumCell grid={{ row, col: 3 }} title="Cena" label="Cena" money disabled={ro} value={e.price} auto={e.sv?.price} note={e.needs === "price" && !e.price ? t("estimates.ui.needsPrice") : null}
                      onChange={(v) => set((x) => { x.extras[ei].price = v ?? 0; if (v) x.extras[ei].needs = null; })}
                      onReset={e.sv ? () => set((x) => { x.extras[ei].price = x.extras[ei].sv!.price; }) : undefined} /></td>
                    <td className="px-0.5"><NumCell grid={{ row, col: 4 }} label="Atlaide" suffix="%" disabled={ro} value={e.discount || null} auto={0} max={100} onChange={(v) => set((x) => { x.extras[ei].discount = v ?? 0; })} /></td>
                    <td className="px-2 text-right font-medium tabular-nums">{eur(er?.total ?? 0)}</td>
                    {!ro && <td className="text-center"><RowDel onSelect={() => select({ pi, ei })} onRemove={() => set((x) => { x.extras.splice(ei, 1); })} /></td>}
                  </tr>
                );
              })}
              <tr className="border-t border-line/70">
                <td className="px-2 py-1 text-small">Montāža</td>
                <td className="px-0.5">
                  <select aria-label={t("estimates.ui.montageKind")} disabled={ro || doc.montageMode === "without"} value={p.montage.kind} onChange={(e) => set((x) => { x.montage.kind = e.target.value as PositionInput["montage"]["kind"]; x.montage.price = null; })}
                    className="w-full cursor-pointer rounded-md border border-transparent bg-transparent px-1.5 py-1 text-small text-ink-2 hover:border-line focus:border-ink focus:outline-none disabled:cursor-default disabled:text-muted">
                    <option value="curtain">{t("estimates.ui.montageCurtain")}</option><option value="blinds">{t("estimates.ui.montageBlinds")}</option><option value="none">{t("estimates.ui.montageNone")}</option>
                  </select>
                </td>
                <td />
                <td className="px-0.5">
                  {doc.montageMode === "with"
                    ? <NumCell grid={{ row: `${p.id}:m`, col: 3 }} title="Montāža" why={p.montage.why} label={t("estimates.ui.montagePrice")} money disabled={ro} value={p.montage.price} auto={p.montage.sv ?? pr.montageAuto}
                        onChange={(v) => set((x) => { x.montage.price = v; })} f={pr.montageF} shown={pr.montage}
                        onFormula={(v, qf) => set((x) => { x.montage.price = v; if (qf) x.montage.qf = qf; else delete x.montage.qf; })}
                        onFx={(fx, v) => set((x) => { x.montage.price = v; x.montage.fx = fx; delete x.montage.qf; })}
                        onReset={p.montage.sv !== undefined ? () => set((x) => { x.montage.price = x.montage.sv ?? null; delete x.montage.qf; const o = originalFx(x.montage.fx); if (o) x.montage.fx = o; }) : undefined} />
                    : <span className="block px-2 text-right text-muted">—</span>}
                </td>
                <td className="px-2 text-right text-muted">—</td>
                <td className="px-2 text-right font-medium tabular-nums">{doc.montageMode === "with" ? eur(pr.montage) : <span className="text-muted">Bez montāžas</span>}</td>
                {!ro && <td />}
              </tr>
              {!ro && (
                <tr><td colSpan={7} className="px-1 pb-1.5 pt-0.5">
                  <button type="button" className="min-h-8 rounded-md px-2 text-small text-ink-2 hover:bg-stone" onClick={() => addExtra(pi)}>+ {t("estimates.ui.addLine")}</button>
                  <button type="button" className="min-h-8 rounded-md px-2 text-small text-ink-2 hover:bg-stone" onClick={() => addRail(pi)}>+ {t("estimates.ui.addRail")}</button>
                </td></tr>
              )}
            </tbody>
          );
        })}
        <tbody className="border-t border-line">
          <tr><td colSpan={ro ? 6 : 7} className="px-2 pb-0.5 pt-2.5 text-micro font-semibold text-muted">{t("estimates.extras.whole")}</td></tr>
          {doc.fees.map((f, i) => (
            <tr key={i} className="border-t border-line/70">
              <td colSpan={2} className="px-0.5 py-0.5"><TextCell grid={{ row: `fee:${i}`, col: 0 }} label={t("estimates.ui.feeName")} disabled={ro} value={f.name} placeholder={t("estimates.ui.feeExample")} onChange={(v) => setDoc((d) => { d.fees[i].name = v; })} /></td>
              <td /><td className="px-0.5"><NumCell grid={{ row: `fee:${i}`, col: 3 }} label={t("estimates.ui.feePrice")} money disabled={ro} value={f.price} onChange={(v) => setDoc((d) => { d.fees[i].price = v ?? 0; })} /></td>
              <td /><td className="px-2 text-right font-medium tabular-nums">{eur(f.price)}</td>
              {!ro && <td className="text-center"><RowDel onRemove={() => setDoc((d) => { d.fees.splice(i, 1); })} /></td>}
            </tr>
          ))}
          <tr className="border-t border-line/70">
            <td colSpan={ro ? 6 : 7} className="px-1 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {!ro && doc.fees.length < 6 && <button type="button" className="min-h-8 rounded-md px-2 text-small text-ink-2 hover:bg-stone" onClick={() => setDoc((d) => { d.fees.push({ name: "", price: 0 }); })}>+ {t("estimates.ui.addFee")}</button>}
                <span className="flex-1" />
                <label className="flex items-center gap-2 text-small text-muted">Stāvu skaits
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
