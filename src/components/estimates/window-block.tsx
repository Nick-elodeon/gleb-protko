"use client";
/**
 * One window of the estimate, as a block of the sheet «Tāme» but cleaner: on the left the window (room, product kind, Platums,
 * Augstums, Karnīze, Logu skaits, note, the window's sum), on the right one compact table per product (Tills / Aizkari / Romiešu /
 * Žalūzijas: Nosaukums · Veids · Skaits/metri · Cena · Atlaide · Kopā) with the product's sum on its header line, and under it one
 * line of «+ строка · + тюль · + портьеры · + римская · + жалюзи». Everything else of the window is in its «…» menu.
 */
import clsx from "clsx";
import { fmtMoney } from "@/lib/money";
import type { PositionResult } from "@/lib/estimates/calc";
import { originalFx } from "@/lib/estimates/formula";
import type { BlockKind, EstimateRules, ExtraInput, LineInput, LineKey, PositionInput } from "@/lib/estimates/types";
import { BLOCK_KINDS } from "@/lib/estimates/types";
import { autoKind, isBlindExtra, windowTitle, type Target } from "@/lib/estimates/ui";
import { NumCell, TextCell } from "./fields";
import { Menu, type MenuItem } from "./popover";
import { sourceText } from "./supplier-dialog";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
export const LINE_LABEL: Record<LineKey, string> = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra" };
/** Product names of the sheet (the client reads them in the PDF in its language). */
export const KIND_LV: Record<BlockKind, string> = { tulle: "Tills", curtain: "Aizkari", blackout: "Aizkari (blackout)", roman: "Romiešu aizkari", other: "Citi" };

/** Column widths of every table of the editor: the same grid for products and «Papildus pakalpojumi». */
export function Cols({ del }: { del?: boolean }) {
  return (
    <colgroup>
      <col style={{ width: "17%" }} /><col style={{ width: "27%" }} /><col style={{ width: "14%" }} /><col style={{ width: "12%" }} /><col style={{ width: "10%" }} /><col style={{ width: "15%" }} />
      {del && <col style={{ width: "5%" }} />}
    </colgroup>
  );
}
export function Head({ del }: { del?: boolean }) {
  return (
    <thead>
      <tr className="text-left text-micro text-muted">
        <th className="px-2 py-1.5 font-medium">Nosaukums</th><th className="px-2 font-medium">Veids</th><th className="px-2 text-right font-medium">Skaits/metri</th>
        <th className="px-2 text-right font-medium">Cena, €</th><th className="px-2 text-right font-medium">Atlaide</th><th className="px-2 text-right font-medium">Kopā, €</th>{del && <th />}
      </tr>
    </thead>
  );
}

/** The row's first cell: the row's name and its handle — a click selects the row (Ctrl/⌘+C, Ctrl/⌘+V, Delete act on it). */
export function RowHandle({ label, selected, onSelect, children }: { label: string; selected: boolean; onSelect: () => void; children?: React.ReactNode }) {
  return (
    <button type="button" data-handle="" aria-pressed={selected} title={t("estimates.kb.rowHint")}
      className={clsx("w-full truncate rounded-md px-2 py-1 text-left text-small hover:bg-stone focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink", selected && "bg-ink/5 font-semibold")}
      onClick={onSelect}>{children ?? label}</button>
  );
}

export type WindowProps = {
  p: PositionInput; pi: number; pr: PositionResult; ro: boolean; rules: EstimateRules; active: boolean; sel: Target | null; recalc: boolean;
  set: (fn: (p: PositionInput) => void, tag?: string) => void;
  onResize: () => void;
  pickLine: (l: LineInput, kind: "fabric" | "tape", name: string) => void;
  menu: MenuItem[];
  select: (t: Target) => void;
  onActivate: () => void;
  addExtra: () => void;
  addBlock: (k: BlockKind) => void;
  addBlind: () => void;
  openSupplier: (ei: number) => void;
  blockMenu: (bi: number) => MenuItem[];
  warn: string | null;
};

export function WindowBlock({ p, pi, pr, ro, rules, active, sel, recalc, set, onResize, pickLine, menu, select, onActivate, addExtra, addBlock, addBlind, openSupplier, blockMenu, warn }: WindowProps) {
  const isSel = (x: Target) => !!sel && sel.pi === x.pi && sel.bi === x.bi && sel.ei === x.ei && sel.key === x.key;
  const winSel = isSel({ pi });
  const blinds = p.extras.map((e, ei) => ({ e, ei })).filter(({ e }) => isBlindExtra(e));
  const blindsTotal = blinds.reduce((s, { ei }) => s + (pr.extras[ei]?.total ?? 0), 0);
  const auto = autoKind(p);
  const size = (fn: (x: PositionInput) => void) => { set(fn); onResize(); };
  return (
    <section id={`win-${p.id}`} aria-label={windowTitle(pi)} onFocusCapture={onActivate} onPointerDownCapture={onActivate}
      className={clsx("grid scroll-mt-24 overflow-hidden rounded-2xl border bg-white transition-shadow md:grid-cols-[220px_minmax(0,1fr)]", winSel ? "border-ink ring-2 ring-ink/15" : active ? "border-ink/30" : "border-line")}>
      {/* ---- the window */}
      <div className="flex flex-col gap-2.5 border-b border-line bg-stone/50 p-4 md:border-b-0 md:border-r">
        <div className="flex items-center gap-1">
          <button type="button" data-handle="" aria-pressed={winSel} title={t("estimates.kb.windowHint")} onClick={() => select({ pi })}
            className="rounded-md px-1 text-h text-ink hover:bg-stone focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink">{windowTitle(pi)}</button>
          {pr.windows > 1 && <span className="text-small text-muted">× {pr.windows}</span>}
          <span className="flex-1" />
          {!ro && <Menu label={t("estimates.win.menu")} items={menu} />}
        </div>
        <TextCell label={t("estimates.ui.room")} look="box" list="est-rooms" disabled={ro} value={p.room} placeholder={t("estimates.ui.room")} onChange={(v) => set((x) => { x.room = v; })} />
        <TextCell label={t("estimates.ui.productType")} look="box" list="est-products" disabled={ro} value={p.productType} placeholder={auto || t("estimates.ui.productType")} onChange={(v) => set((x) => { x.productType = v; })} />
        <div className="grid grid-cols-2 gap-2">
          <Field label="Platums, m"><NumCell look="box" strong grid={{ row: `${p.id}:w`, col: 2 }} label={t("estimates.ui.width")} disabled={ro} value={p.width} max={30} onChange={(v) => size((x) => { x.width = v; })} /></Field>
          <Field label="Augstums, m"><NumCell look="box" strong grid={{ row: `${p.id}:w`, col: 3 }} label={t("estimates.ui.height")} disabled={ro} value={p.height} max={30} onChange={(v) => size((x) => { x.height = v; })} /></Field>
          <Field label="Karnīze, m"><NumCell look="box" grid={{ row: `${p.id}:w2`, col: 2 }} label={t("estimates.ui.cornice")} disabled={ro} value={p.cornice} auto={p.width} max={30} onChange={(v) => size((x) => { x.cornice = v; })} /></Field>
          <Field label="Logu skaits"><NumCell look="box" grid={{ row: `${p.id}:w2`, col: 3 }} label={t("estimates.ui.windows")} disabled={ro} value={p.windows} required={1} min={1} max={200} onChange={(v) => size((x) => { x.windows = Math.max(1, Math.round(v ?? 1)); })} /></Field>
        </div>
        {warn && <p className="text-micro text-warn-text">⚠ {warn}</p>}
        <TextCell label={t("estimates.ui.posNote")} look="box" disabled={ro} value={p.note} placeholder={t("estimates.ui.posNote")} onChange={(v) => set((x) => { x.note = v; })} />
        <div className="mt-auto pt-1">
          {p.smart?.input && <p className="text-micro text-muted" aria-live="polite">{recalc ? t("estimates.ui.recalc") : t("estimates.win.resizeHint")}</p>}
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-small text-muted">Kopā</span>
            <b className="text-h tabular-nums">{eur(pr.total)}</b>
          </div>
          {pr.windows > 1 && <div className="text-right text-micro text-muted tabular-nums">{eur(pr.perWindow)} × {pr.windows}</div>}
        </div>
      </div>

      {/* ---- the products */}
      <div className="flex min-w-0 flex-col gap-3 px-4 pb-3.5 pt-3">
        {p.blocks.map((b, bi) => {
          const br = pr.blocks[bi];
          if (!br) return null;
          const blockSel = isSel({ pi, bi });
          return (
            <div key={b.id} className={clsx("rounded-xl", blockSel && "ring-2 ring-ink/20")}>
              <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                <button type="button" data-handle="" aria-pressed={blockSel} title={t("estimates.kb.blockHint")} onClick={() => select({ pi, bi })}
                  className="sr-only focus:not-sr-only focus:rounded-md focus:px-1 focus:text-small focus:outline focus:outline-2 focus:outline-ink">{KIND_LV[b.kind]}</button>
                <select aria-label={t("estimates.ui.blockKind")} disabled={ro} value={b.kind} onChange={(e) => set((x) => { x.blocks[bi].kind = e.target.value as BlockKind; })}
                  className="-ml-1 cursor-pointer rounded-md border border-transparent bg-transparent px-1 py-0.5 text-body font-semibold hover:border-line focus:border-ink focus:outline-none disabled:cursor-default">
                  {BLOCK_KINDS.map((k) => <option key={k} value={k}>{KIND_LV[k]}</option>)}
                </select>
                <span className="truncate text-small text-muted">{b.lines.fabric.name}</span>
                {b.kind !== "roman" && b.kind !== "other" && (
                  <label className="flex items-center gap-0.5 text-small text-muted">1:
                    <span className="w-14"><NumCell label={t("estimates.ui.fold")} title={t("estimates.ui.fold")} disabled={ro} value={b.fold} auto={rules.kinds[b.kind].fold} min={0.5} max={6} onChange={(v) => set((x) => { x.blocks[bi].fold = v; })} /></span>
                  </label>
                )}
                <span className="flex-1" />
                <b className="text-body tabular-nums">{eur(br.total)}</b>
                {!ro && <Menu label={t("estimates.win.blockMenu")} items={blockMenu(bi)} />}
              </div>
              <table className="w-full table-fixed border-collapse text-small">
                <Cols /><Head />
                <tbody>
                  {br.lines.map((l) => {
                    const z = b.lines[l.key];
                    const rowSel = isSel({ pi, bi, key: l.key });
                    const row = `${p.id}:${b.id}:${l.key}`;
                    const noPrice = z.needs === "price" && !l.price;
                    return (
                      <tr key={l.key} className={clsx("border-t border-line/70", rowSel && "bg-ink/[0.04]")}>
                        <td className="px-0.5 py-0.5"><RowHandle label={LINE_LABEL[l.key]} selected={rowSel} onSelect={() => select({ pi, bi, key: l.key })} /></td>
                        <td className="px-0.5">{l.key === "fabric" || l.key === "tape"
                          ? <TextCell grid={{ row, col: 1 }} label={`${LINE_LABEL[l.key]} · Veids`} list={l.key === "fabric" ? "est-fabrics" : "est-tapes"} disabled={ro} value={z.name} placeholder={l.key === "tape" ? rules.tapeName : ""}
                              onChange={(v) => set((x) => { pickLine(x.blocks[bi].lines[l.key], l.key as "fabric" | "tape", v); })} />
                          : <TextCell grid={{ row, col: 1 }} label={`${LINE_LABEL[l.key]} · Veids`} disabled={ro} value={z.name} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].name = v; })} />}</td>
                        <td className="px-0.5"><NumCell grid={{ row, col: 2 }} title={LINE_LABEL[l.key]} why={z.why} label={`${LINE_LABEL[l.key]} · Skaits`} disabled={ro} value={z.qty} auto={z.sv?.qty ?? l.qtyAuto}
                          onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].qty = v; })}
                          f={l.f} shown={l.qty} onFormula={(v, qf) => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = v; y.qf = qf; })}
                          onFx={(fx, v) => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = v; y.fx = fx; y.qf = null; })}
                          onReset={z.sv ? () => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = y.sv!.qty; y.qf = null; y.fx = originalFx(y.fx); }) : undefined} /></td>
                        <td className="px-0.5"><NumCell grid={{ row, col: 3 }} title={`${LINE_LABEL[l.key]} · Cena`} note={noPrice ? t("estimates.ui.needsPrice") : null} label={`${LINE_LABEL[l.key]} · Cena`} money disabled={ro}
                          value={l.priceManual ? z.price : null} auto={l.priceManual ? (z.sv?.price ?? l.priceAuto) : l.price}
                          onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].price = v; if (v) x.blocks[bi].lines[l.key].needs = null; })}
                          onReset={z.sv ? () => set((x) => { const y = x.blocks[bi].lines[l.key]; y.price = y.sv!.price; }) : undefined} /></td>
                        <td className="px-0.5"><NumCell grid={{ row, col: 4 }} label={`${LINE_LABEL[l.key]} · Atlaide`} suffix="%" disabled={ro} value={z.discount}
                          auto={z.sv ? z.sv.discount : l.discountManual ? undefined : l.discount} max={100} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].discount = v; })}
                          onReset={z.sv ? () => set((x) => { const y = x.blocks[bi].lines[l.key]; y.discount = y.sv!.discount; }) : undefined} /></td>
                        <td className="px-2 text-right font-medium tabular-nums">{eur(l.total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })}

        {blinds.length > 0 && (
          <div>
            <div className="mb-1 flex items-center gap-2">
              <span className="text-body font-semibold">Žalūzijas</span>
              <span className="flex-1" />
              <b className="text-body tabular-nums">{eur(blindsTotal)}</b>
            </div>
            <table className="w-full table-fixed border-collapse text-small">
              <Cols del={!ro} /><Head del={!ro} />
              <tbody>
                {blinds.map(({ e, ei }) => <BlindRow key={e.id} e={e} ei={ei} pi={pi} p={p} pr={pr} ro={ro} sel={isSel({ pi, ei })} set={set} select={select} openSupplier={openSupplier} />)}
              </tbody>
            </table>
          </div>
        )}

        {p.blocks.length === 0 && blinds.length === 0 && <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-small text-muted">{t("estimates.win.empty")}</p>}

        {!ro && (
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 self-start rounded-lg border border-dashed border-line px-1.5 py-1 text-small text-ink-2">
            <AddBtn onClick={addExtra}>{t("estimates.win.addLine")}</AddBtn><Dot />
            <AddBtn onClick={() => addBlock("tulle")}>{t("estimates.win.addTulle")}</AddBtn><Dot />
            <AddBtn onClick={() => addBlock("curtain")}>{t("estimates.win.addCurtain")}</AddBtn><Dot />
            <AddBtn onClick={() => addBlock("roman")}>{t("estimates.win.addRoman")}</AddBtn><Dot />
            <AddBtn onClick={addBlind}>{t("estimates.win.addBlind")}</AddBtn>
          </div>
        )}
      </div>
    </section>
  );
}

function BlindRow({ e, ei, pi, p, pr, ro, sel, set, select, openSupplier }: {
  e: ExtraInput; ei: number; pi: number; p: PositionInput; pr: PositionResult; ro: boolean; sel: boolean;
  set: (fn: (p: PositionInput) => void) => void; select: (t: Target) => void; openSupplier: (ei: number) => void;
}) {
  const er = pr.extras[ei];
  const row = `${p.id}:e:${e.id}`;
  return (
    <tr className={clsx("border-t border-line/70 align-top", sel && "bg-ink/[0.04]")}>
      <td className="px-0.5 py-0.5">
        <TextCell grid={{ row, col: 0 }} label="Nosaukums" list="est-extras" disabled={ro} value={e.name} onChange={(v) => set((x) => { x.extras[ei].name = v; })} />
        <button type="button" disabled={ro} onClick={() => openSupplier(ei)}
          className={clsx("mt-0.5 block max-w-full truncate px-2 text-left text-micro hover:underline", !e.supplier ? "text-primary" : e.supplier.source === "live" || e.supplier.source === "pricelist" ? "text-muted" : "text-warn-text")}>
          {e.supplier ? (e.supplier.supplier === "anwis" ? sourceText(e.supplier) : `${e.supplier.supplier === "zaluzi" ? "ZALUZI.LV" : "Dextera"} · ${sourceText(e.supplier)}`) : t("suppliers.dlg.open")}
        </button>
      </td>
      <td className="px-0.5"><TextCell grid={{ row, col: 1 }} label="Veids" disabled={ro} value={e.variant} onChange={(v) => set((x) => { x.extras[ei].variant = v; })} /></td>
      <td className="px-0.5"><NumCell grid={{ row, col: 2 }} title="Žalūzijas" why={e.why} label="Skaits" disabled={ro} value={e.qty} auto={e.sv?.qty ?? er?.qtyAuto ?? undefined} suffix={e.unit}
        onChange={(v) => set((x) => { x.extras[ei].qty = v; })} f={er?.f} shown={er?.qty}
        onFormula={(v, qf) => set((x) => { x.extras[ei].qty = v; x.extras[ei].qf = qf; })}
        onFx={(fx, v) => set((x) => { x.extras[ei].qty = v; x.extras[ei].fx = fx; x.extras[ei].qf = null; })} /></td>
      <td className="px-0.5"><NumCell grid={{ row, col: 3 }} title="Cena" label="Cena" money disabled={ro} value={e.price} auto={e.sv?.price} note={e.needs === "price" && !e.price ? t("estimates.ui.needsPrice") : null}
        onChange={(v) => set((x) => { x.extras[ei].price = v ?? 0; if (v) x.extras[ei].needs = null; })}
        onReset={e.sv ? () => set((x) => { x.extras[ei].price = x.extras[ei].sv!.price; }) : undefined}
        f={er?.priceF ?? undefined} shown={e.price} onFx={(fx, v) => set((x) => { const z = x.extras[ei]; z.price = v; if (z.supplier) z.supplier.fx = fx; })} /></td>
      <td className="px-0.5"><NumCell grid={{ row, col: 4 }} label="Atlaide" suffix="%" disabled={ro} value={e.discount || null} auto={0} max={100} onChange={(v) => set((x) => { x.extras[ei].discount = v ?? 0; })} /></td>
      <td className="px-2 py-1.5 text-right font-medium tabular-nums">{eur(er?.total ?? 0)}</td>
      {!ro && <td className="py-1 text-center"><RowDel onSelect={() => select({ pi, ei })} onRemove={() => set((x) => { x.extras.splice(ei, 1); })} /></td>}
    </tr>
  );
}

/** ✕ at the end of an extra row (Delete on the selected row does the same; Ctrl/⌘+Z brings it back). */
export function RowDel({ onRemove, onSelect }: { onRemove: () => void; onSelect?: () => void }) {
  return (
    <button type="button" tabIndex={-1} aria-label={t("estimates.ui.remove")} title={t("estimates.ui.remove")} onFocus={onSelect}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-60 hover:bg-stone hover:text-bad-text hover:opacity-100" onClick={onRemove}>✕</button>
  );
}

function AddBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <button type="button" className="min-h-8 rounded-md px-2 hover:bg-stone hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink" onClick={onClick}>+ {children}</button>;
}
const Dot = () => <span aria-hidden className="text-muted/60">·</span>;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-0.5 text-micro text-muted">{label}{children}</label>;
}
