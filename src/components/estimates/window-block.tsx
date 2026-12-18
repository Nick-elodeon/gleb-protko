"use client";
/**
 * One window of the estimate, as a block of the sheet «Tāme» but cleaner (owner 15.12, review 16.12).
 *  - Left: the window with a label on every field (Помещение, Изделие, Ширина окна, Высота, Карниз (= ширина окна), Кол-во окон),
 *    «+ примечание», and the window's sum as its parts: «Ткань и работа 913,36 + Карниз и монтаж 300,16 = 1 213,52 €».
 *  - Right: one compact table per product with its line «Tills · Ткань: Serim 28 · Сборка 1:2 ▾ · 1 полотно … 280,51 €» (column
 *    names once, on the first table; «Atlaide» only when a row has a discount), then «Карниз и монтаж» (rails, brackets, hooks,
 *    tiebacks and the montage of this window; collapsible, its sum on its line).
 *  - Collapsed: one line «Logs 1 · Viesistaba · 3,78×2,49 · Tills 280,51 · Aizkari 632,85 · 1 213,52 € ▸».
 * The names that go to the client's PDF stay LV (Nosaukums, Veids, Audums, Darbs…); buttons, hints and questions are RU.
 * A phone (< 640 px): every row of a table is a compact card (`NARROW`): the name and the variant on top, «Skaits · Cena · Kopā · ✕»
 * in one row under it, each number with its small column name; the window's fields stand above the tables below 1024 px.
 */
import { useRef, useState } from "react";
import clsx from "clsx";
import { fmtMoney } from "@/lib/money";
import { findItem, SELF_REF, withoutSelf, type PositionResult } from "@/lib/estimates/calc";
import { cutRollOf } from "@/lib/estimates/supplier-price/price";
import { originalFx, type Fx } from "@/lib/estimates/formula";
import type { BlockKind, EstimateRules, ExtraInput, LineInput, LineKey, PositionInput } from "@/lib/estimates/types";
import { BLOCK_KINDS } from "@/lib/estimates/types";
import { attachedTo, autoKind, FOLDS, foldOf, foldText, isBlindExtra, isMetres, isRatioName, panelsOf, qtyText, rowKey, windowTitle, type Question, type Target } from "@/lib/estimates/ui";
import { NumCell, TextCell } from "./fields";
import { Menu, type MenuItem } from "./popover";
import { sourceText } from "./supplier-dialog";
import { lineHint } from "@/lib/estimates/why-hint";
import { hasHalfChip, hasRateChips, patternOf, priceToSave, TULLE_HALF, WORK_RATES } from "@/lib/estimates/ux-chips";
import type { CatalogItem } from "@/lib/estimates/types";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const num2 = (c: number) => (c / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
export const LINE_LABEL: Record<LineKey, string> = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra" };
/** Product names of the sheet (the client reads them in the PDF in its language). */
export const KIND_LV: Record<BlockKind, string> = { tulle: "Tills", curtain: "Aizkari", blackout: "Aizkari (blackout)", roman: "Romiešu aizkari", other: "Citi" };
const UNITS = ["gab.", "m", "m²", "kompl."];
/** RU title of a line in the formula card («Работа: …»). */
const lineTitle = (k: LineKey) => ({ fabric: t("estimates.line.fabric"), work: t("estimates.line.work"), tape: t("estimates.line.tape"), hooks: t("estimates.line.hooks") })[k];

/**
 * Phone (< 640 px): the tables become cards — CSS only, a wide screen keeps the table as is. A row wraps: the name and the variant on
 * the first line, the numbers on the second, each with its column name from `data-label`; ✕ always visible on touch.
 */
export const NARROW = {
  table: "max-sm:block",
  hide: "max-sm:hidden",
  body: "max-sm:block",
  row: "max-sm:flex max-sm:flex-wrap max-sm:items-end max-sm:py-1",
  name: "max-sm:w-[38%] max-sm:min-w-0",
  kind: "max-sm:w-[62%] max-sm:min-w-0",
  num: "max-sm:min-w-0 max-sm:flex-1 max-sm:before:block max-sm:before:px-2 max-sm:before:text-micro max-sm:before:text-muted max-sm:before:content-[attr(data-label)]",
  del: "max-sm:w-8 max-sm:shrink-0",
} as const;

/** Column widths: the same grid for every table of a window, the «Atlaide» column only when shown. */
export function Cols({ disc, del }: { disc: boolean; del: boolean }) {
  return (
    <colgroup className={NARROW.hide}>
      <col style={{ width: "16%" }} /><col style={{ width: disc ? "24%" : "32%" }} /><col style={{ width: "19%" }} /><col style={{ width: "12%" }} />
      {disc && <col style={{ width: "8%" }} />}
      <col style={{ width: "14%" }} />
      {del && <col style={{ width: "4%" }} />}
    </colgroup>
  );
}
export function Head({ disc, del }: { disc: boolean; del: boolean }) {
  return (
    <thead className={NARROW.hide}>
      <tr className="text-left text-micro text-muted">
        <th className="px-2 py-1.5 font-medium">Nosaukums</th><th className="px-2 font-medium">Veids</th><th className="px-2 text-right font-medium">Skaits</th>
        <th className="px-2 text-right font-medium">Cena, €</th>{disc && <th className="px-2 text-right font-medium">Atlaide</th>}<th className="px-2 text-right font-medium">Kopā, €</th>{del && <th />}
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

/** The amber dot of a row with an open question (a click opens «Вопросы» at it). */
function QDot({ qs, onOpen }: { qs: Question[] | undefined; onOpen: () => void }) {
  if (!qs?.length) return null;
  return (
    <button type="button" tabIndex={-1} aria-label={t("estimates.q.dot", { n: qs.length })} title={qs.map((q) => q.text).join("\n")} onClick={onOpen} data-qdot=""
      className="absolute left-0 top-1/2 h-2 w-2 -translate-x-1 -translate-y-1/2 rounded-full bg-warn ring-2 ring-white" />
  );
}

/** ✕ of a row, seen on hover / focus, always on a phone or a touch screen (Delete on the selected row does the same; Ctrl/⌘+Z brings it back). */
export function RowDel({ onRemove, onSelect, label }: { onRemove: () => void; onSelect?: () => void; label?: string }) {
  return (
    <button type="button" tabIndex={-1} aria-label={label ?? t("estimates.ui.remove")} title={label ?? t("estimates.ui.remove")} onFocus={onSelect} data-del=""
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 hover:bg-stone hover:text-bad-text focus:opacity-100 group-hover:opacity-100 max-sm:h-9 max-sm:w-8 max-sm:opacity-100 [@media(hover:none)]:opacity-100" onClick={onRemove}>✕</button>
  );
}

export type WindowProps = {
  p: PositionInput; pi: number; pr: PositionResult; ro: boolean; rules: EstimateRules; active: boolean; sel: Target | null; recalc: boolean;
  montageOn: boolean;
  collapsed: boolean; onCollapse: (v: boolean) => void;
  set: (fn: (p: PositionInput) => void, tag?: string) => void;
  onResize: () => void;
  pickLine: (l: LineInput, kind: "fabric" | "tape", name: string) => void;
  pickExtra: (e: ExtraInput, name: string) => void;
  menu: MenuItem[];
  select: (t: Target) => void;
  onActivate: () => void;
  /** «+ строка» of a product table: a quick row (tiebacks, wall hooks, tassels) or an empty one (-1). */
  addQuick: (i: number) => void;
  /** «+ в карниз и монтаж»: an empty row; `rail` — a cornice row (Sliedes). */
  addExtra: (rail?: boolean) => void;
  addBlock: (k: BlockKind) => void;
  addBlind: () => void;
  /** «Подобрать строки» — visible in the window, not in «⋯». */
  onSuggest: () => void;
  openSupplier: (ei: number) => void;
  removeExtra: (ei: number) => void;
  blockMenu: (bi: number) => MenuItem[];
  /** «Сборка»: a ratio, or null — back to the default. */
  onFold: (bi: number, v: number | null) => void;
  warn: string | null;
  /** «Atlaide» column: a row has a discount, or «Скидка на строку…» asked for it. */
  showDisc: boolean;
  extrasOpen: boolean; onExtrasOpen: (v: boolean) => void;
  /** Cells just recalculated (`<row>#q|p|t|w|h|c|n`) and the row to point at (a question). */
  flash: Set<string>; hl: string | null;
  qRows: Map<string, Question[]>; onQuestions: (row: string) => void;
  busy: boolean;
  /** Rows whose system value the current rules would compute differently (why-rules.ts). */
  oldRules?: Set<string>;
  /** The price list (for «Сохранить в прайс»: a fabric it has no price for). */
  catalog?: readonly CatalogItem[];
  /** «рисунок +0,50» at the fabric of a suggested block: the fill counts it again (owner 16.12). */
  onPattern?: (bi: number, on: boolean) => void;
  /** «Сохранить в прайс»: the fabric with the price typed here goes to the price list. */
  onSavePrice?: (bi: number, name: string, price: number) => void;
};

export function WindowBlock(props: WindowProps) {
  const { p, pi, pr, ro, rules, active, sel, recalc, set, onResize, pickLine, menu, select, onActivate, addQuick, addBlock, addBlind, onSuggest, openSupplier, blockMenu, warn, showDisc, collapsed, onCollapse, flash, hl, qRows, onQuestions } = props;
  const isSel = (x: Target) => !!sel && sel.pi === x.pi && sel.bi === x.bi && sel.ei === x.ei && sel.key === x.key;
  const winSel = isSel({ pi });
  // rows of a product block (lining, sewn-on tape, the bottom fabric of a combined curtain — owner 16.12, №439): inside that block
  const inBlock = (e: ExtraInput) => attachedTo(p, e) !== null;
  const ownTotal = (bi: number) => p.extras.reduce((s, e, ei) => s + (attachedTo(p, e) === bi ? (pr.extras[ei]?.total ?? 0) : 0), 0);
  const blinds = p.extras.map((e, ei) => ({ e, ei })).filter(({ e }) => !inBlock(e) && isBlindExtra(e));
  const rails = p.extras.map((e, ei) => ({ e, ei })).filter(({ e }) => !inBlock(e) && !isBlindExtra(e));
  const attachedTotal = p.extras.reduce((s, e, ei) => s + (inBlock(e) ? (pr.extras[ei]?.total ?? 0) : 0), 0);
  const blindsTotal = blinds.reduce((s, { ei }) => s + (pr.extras[ei]?.total ?? 0), 0);
  const railsTotal = rails.reduce((s, { ei }) => s + (pr.extras[ei]?.total ?? 0), 0) + pr.montage;
  const goodsTotal = pr.blocksTotal + blindsTotal + attachedTotal;
  const auto = autoKind(p);
  const size = (fn: (x: PositionInput) => void) => { set(fn); onResize(); };
  const [noteOpen, setNoteOpen] = useState(false);
  const fabricRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const del = !ro;
  const sizeText = p.width && p.height ? `${qtyText(p.width, true)}×${qtyText(p.height, true)}` : "";
  const w = rowKey.window(p);
  const fl = (row: string, c: string) => flash.has(`${row}#${c}`);

  if (collapsed) {
    return (
      <section id={`win-${p.id}`} aria-label={windowTitle(pi)} className={clsx("scroll-mt-24 rounded-2xl border bg-white", active ? "border-ink/30" : "border-line")}>
        <button type="button" aria-expanded={false} onClick={() => onCollapse(false)} data-collapsed=""
          className="flex min-h-12 w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl px-4 py-2.5 text-left text-small hover:bg-stone/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink">
          <b className="text-body">{windowTitle(pi)}</b>
          {p.room && <><Sep />{p.room}</>}
          {sizeText && <><Sep /><span className="tabular-nums">{sizeText}</span></>}
          {pr.windows > 1 && <><Sep />× {pr.windows}</>}
          {p.blocks.map((b, bi) => <span key={b.id} className="tabular-nums"><Sep />{KIND_LV[b.kind]} {num2((pr.blocks[bi]?.total ?? 0) + ownTotal(bi))}</span>)}
          {blinds.length > 0 && <span className="tabular-nums"><Sep />Žalūzijas {num2(blindsTotal)}</span>}
          <span className="flex-1" />
          <b className="text-body tabular-nums">{eur(pr.total)}</b>
          <span aria-hidden className="text-muted">▸</span>
        </button>
      </section>
    );
  }

  let headDone = false;
  const head = () => { if (headDone) return null; headDone = true; return <Head disc={showDisc} del={del} />; };
  const cols = <Cols disc={showDisc} del={del} />;

  return (
    <section id={`win-${p.id}`} aria-label={windowTitle(pi)} onFocusCapture={onActivate} onPointerDownCapture={onActivate}
      className={clsx("grid scroll-mt-24 overflow-hidden rounded-2xl border bg-white transition-shadow lg:grid-cols-[220px_minmax(0,1fr)]", winSel ? "border-ink ring-2 ring-ink/15" : active ? "border-ink/30" : "border-line")}>
      {/* ---- the window */}
      <div className="flex flex-col gap-2 border-b border-line bg-stone/50 p-4 lg:border-b-0 lg:border-r">
        <div className="flex items-center gap-1">
          <button type="button" aria-expanded aria-label={t("estimates.win.collapse")} title={t("estimates.win.collapse")} onClick={() => onCollapse(true)}
            className="-ml-1 flex h-7 w-6 items-center justify-center rounded-md text-muted hover:bg-stone hover:text-ink">▾</button>
          <button type="button" data-handle="" aria-pressed={winSel} title={t("estimates.kb.windowHint")} onClick={() => select({ pi })}
            className="rounded-md px-1 text-h text-ink hover:bg-stone focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink">{windowTitle(pi)}</button>
          {pr.windows > 1 && <span className="text-small text-muted">× {pr.windows}</span>}
          <span className="flex-1" />
          {!ro && <Menu label={t("estimates.win.menu")} items={menu} />}
        </div>
        <Field label={t("estimates.win.room")}><TextCell look="box" list="est-rooms" disabled={ro} label={t("estimates.win.room")} value={p.room} onChange={(v) => set((x) => { x.room = v; })} /></Field>
        <Field label={t("estimates.win.product")}><TextCell look="box" list="est-products" disabled={ro} label={t("estimates.win.product")} value={p.productType} placeholder={auto || "—"} onChange={(v) => set((x) => { x.productType = v; })} /></Field>
        <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
          <Field label={t("estimates.win.width")}><NumCell look="box" strong flash={fl(w, "w")} grid={{ row: w, col: 2 }} label={t("estimates.ui.width")} unit={t("estimates.unit.m")} disabled={ro} value={p.width} max={30} onChange={(v) => size((x) => { x.width = v; })} /></Field>
          <Field label={t("estimates.win.height")}><NumCell look="box" strong flash={fl(w, "h")} grid={{ row: w, col: 3 }} label={t("estimates.ui.height")} unit={t("estimates.unit.m")} disabled={ro} value={p.height} max={30} onChange={(v) => size((x) => { x.height = v; })} /></Field>
          <Field label={p.cornice ? t("estimates.win.cornice") : t("estimates.win.corniceAuto")}><NumCell look="box" flash={fl(w, "c")} grid={{ row: `${p.id}:w2`, col: 2 }} label={t("estimates.ui.cornice")} unit={t("estimates.unit.m")} disabled={ro} value={p.cornice} auto={p.width} max={30} onChange={(v) => size((x) => { x.cornice = v; })} /></Field>
          <Field label={t("estimates.win.count")}><NumCell look="box" flash={fl(w, "n")} grid={{ row: `${p.id}:w2`, col: 3 }} label={t("estimates.ui.windows")} disabled={ro} value={p.windows} required={1} min={1} max={200} onChange={(v) => size((x) => { x.windows = Math.max(1, Math.round(v ?? 1)); })} /></Field>
        </div>
        {warn && <p className="text-micro text-warn-text">⚠ {warn}</p>}
        {qRows.get(w)?.length ? <button type="button" className="self-start text-left text-micro text-warn-text underline underline-offset-2" onClick={() => onQuestions(w)} data-qdot="">● {t("estimates.win.question", { n: qRows.get(w)!.length })}</button> : null}
        {p.note || noteOpen
          ? <Field label={t("estimates.win.note")}><TextCell look="box" disabled={ro} label={t("estimates.ui.posNote")} value={p.note} onChange={(v) => set((x) => { x.note = v; })} /></Field>
          : !ro && <button type="button" className="self-start rounded-md px-1 text-small text-ink-2 hover:bg-stone hover:text-ink" onClick={() => setNoteOpen(true)}>+ {t("estimates.win.addNote")}</button>}
        {!ro && <button type="button" className="min-h-9 self-start rounded-lg border border-line bg-white px-2.5 text-small hover:border-ink disabled:opacity-50" disabled={props.busy} title={t("estimates.ui.suggestHint")} onClick={onSuggest} data-suggest="">{props.busy ? t("estimates.ui.filling") : t("estimates.ui.suggest")}</button>}
        <div className="mt-auto border-t border-line pt-2 text-small" aria-live="polite">
          {recalc && p.smart?.input && <p className="mb-1 text-micro text-muted">{t("estimates.ui.recalc")}</p>}
          <div className="tabular-nums leading-snug text-ink-2" data-win-sum="">
            <span className="whitespace-nowrap">{t("estimates.win.goods")} {num2(goodsTotal * pr.windows)}</span>
            {" + "}<span className="whitespace-nowrap">{t("estimates.win.rails")} {num2(railsTotal * pr.windows)}</span>{" ="}
          </div>
          <div className="mt-0.5 text-right"><b className="text-h tabular-nums">{eur(pr.total)}</b></div>
          {pr.windows > 1 && <div className="text-right text-micro text-muted tabular-nums">{eur(pr.perWindow)} × {pr.windows}</div>}
        </div>
      </div>

      {/* ---- the products */}
      <div className="flex min-w-0 flex-col gap-3 px-4 pb-3.5 pt-3">
        {p.blocks.map((b, bi) => {
          const br = pr.blocks[bi];
          if (!br) return null;
          const blockSel = isSel({ pi, bi });
          const curtain = b.kind !== "roman" && b.kind !== "other";
          const fold = curtain ? foldOf(p, bi, rules) : null;
          const pn = curtain ? panelsOf(p, bi) : null;
          const panelsText = pn?.drops && pn.roll ? t("estimates.win.drops", { n: pn.drops, w: qtyText(pn.roll, true) }) : pn?.panels === 1 ? t("estimates.win.panel1") : pn?.panels === 2 ? t("estimates.win.panel2") : "";
          return (
            <div key={b.id} className={clsx("rounded-xl", blockSel && "ring-2 ring-ink/20")} ref={(el) => { fabricRefs.current[b.id] = el; }}>
              <div className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-small" data-product-line="">
                <button type="button" data-handle="" aria-pressed={blockSel} title={t("estimates.kb.blockHint")} onClick={() => select({ pi, bi })}
                  className="sr-only focus:not-sr-only focus:rounded-md focus:px-1 focus:text-small focus:outline focus:outline-2 focus:outline-ink">{KIND_LV[b.kind]}</button>
                <select aria-label={t("estimates.ui.blockKind")} disabled={ro} value={b.kind} onChange={(e) => { set((x) => { x.blocks[bi].kind = e.target.value as BlockKind; }); if (b.lines.fabric.sv) onResize(); }}
                  className="-ml-1 cursor-pointer rounded-md border border-transparent bg-transparent px-1 py-0.5 text-body font-semibold hover:border-line focus:border-ink focus:outline-none disabled:cursor-default">
                  {BLOCK_KINDS.map((k) => <option key={k} value={k}>{KIND_LV[k]}</option>)}
                </select>
                <Sep />
                <button type="button" className="max-w-[16rem] truncate rounded-md px-1 py-0.5 hover:bg-stone" title={t("estimates.win.fabricHint")}
                  onClick={() => (fabricRefs.current[b.id]?.querySelector<HTMLInputElement>(`[data-row="${rowKey.line(p, b, "fabric")}"][data-col="1"]`))?.focus()}>
                  <span className="text-muted">{t("estimates.win.fabric")}</span> <b className="font-semibold">{b.lines.fabric.name || "—"}</b>
                </button>
                <FabricChips {...props} bi={bi} />
                {fold && <><Sep /><FoldSelect value={fold.value} isDefault={fold.isDefault} ro={ro || props.busy} onChange={(v) => props.onFold(bi, v)} /></>}
                {panelsText && <><Sep /><span className="text-ink-2">{panelsText}</span></>}
                <span className="flex-1" />
                <b className="text-body tabular-nums">{eur(br.total + ownTotal(bi))}</b>
                {!ro && <Menu label={t("estimates.win.blockMenu")} items={blockMenu(bi)} />}
              </div>
              <table className={clsx("w-full table-fixed border-collapse text-small", NARROW.table)}>
                {cols}{head()}
                <tbody className={NARROW.body}>
                  {br.lines.map((l) => {
                    const z = b.lines[l.key];
                    const rowSel = isSel({ pi, bi, key: l.key });
                    const row = rowKey.line(p, b, l.key);
                    const noPrice = z.needs === "price" && !l.price;
                    const roman = b.kind === "roman";
                    const unit = l.key === "work" ? (roman ? t("estimates.unit.m2") : t("estimates.unit.seam")) : l.key === "hooks" ? t("estimates.unit.pcs") : t("estimates.unit.m");
                    const barName = `${windowTitle(pi)} · ${KIND_LV[b.kind]}${b.lines.fabric.name.trim() ? ` ${b.lines.fabric.name.trim()}` : ""} · ${LINE_LABEL[l.key]}`;
                    const ratioLabel = l.key === "tape" && curtain && (isRatioName(z.name) || !z.name.trim()) && fold;
                    // the card says what the line holds now, then the system's value («вернуть расчёт») and its explanation
                    const why = lineHint({ why: z.why, qty: l.qty, price: l.price, discount: l.discount, total: l.total, qtyHand: z.qty !== null, priceHand: l.priceManual,
                      sysQty: z.sv?.qty ?? l.qtyAuto, sysPrice: z.sv?.price ?? l.priceAuto, fx: z.fx, unit, metres: l.key !== "hooks" && !(l.key === "work" && roman), oldRules: props.oldRules?.has(row) });
                    return (
                      <tr key={l.key} className={clsx("group border-t border-line/70", NARROW.row, rowSel && "bg-ink/[0.04]", hl === row && "bg-warn/15")} data-line-row={row}>
                        <td className={clsx("relative px-0.5 py-0.5", NARROW.name)}><QDot qs={qRows.get(row)} onOpen={() => onQuestions(row)} /><RowHandle label={LINE_LABEL[l.key]} selected={rowSel} onSelect={() => select({ pi, bi, key: l.key })} /></td>
                        <td className={clsx("px-0.5", NARROW.kind)}>{l.key === "fabric" || (l.key === "tape" && !ratioLabel)
                          ? <TextCell grid={{ row, col: 1 }} label={`${LINE_LABEL[l.key]} · Veids`} list={l.key === "fabric" ? "est-fabrics" : "est-tapes"} disabled={ro} value={z.name} placeholder={l.key === "tape" ? rules.tapeName : ""}
                              onChange={(v) => { set((x) => { pickLine(x.blocks[bi].lines[l.key], l.key as "fabric" | "tape", v); }); if (l.key === "fabric" && z.sv) onResize(); }} />
                          : ratioLabel
                            ? <span className="block px-2 py-1 text-ink-2" title={t("estimates.win.ratioHere")} data-ratio-label="">{foldText(fold.value)}</span>
                            : l.key === "work" && hasRateChips(b)
                              ? <span className="flex items-center gap-1"><span className="min-w-0 flex-1"><TextCell grid={{ row, col: 1 }} label={`${LINE_LABEL[l.key]} · Veids`} disabled={ro} value={z.name} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].name = v; })} /></span>
                                  <RateChips price={l.price} ro={ro} onPick={(c) => set((x) => { const y = x.blocks[bi].lines.work; y.price = c; y.needs = null; })} /></span>
                              : <TextCell grid={{ row, col: 1 }} label={`${LINE_LABEL[l.key]} · Veids`} disabled={ro} value={z.name} placeholder={l.key === "hooks" ? "āķi" : ""} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].name = v; })} />}</td>
                        <td className={clsx("px-0.5", NARROW.num)} data-label="Skaits"><NumCell grid={{ row, col: 2 }} title={lineTitle(l.key)} line={l.key} why={why} label={`${LINE_LABEL[l.key]} · Skaits`} bar={`${barName} · Skaits`} disabled={ro} value={z.qty !== null ? l.qty : null} auto={z.sv?.qty ?? l.qtyAuto}
                          show={l.key === "hooks" ? "pcs" : "m"} unit={unit} unitText={unit} flash={fl(row, "q")} vars={withoutSelf(br.vars, l.key)} self={SELF_REF[l.key] ?? null}
                          onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].qty = v; })}
                          f={l.f} shown={l.qty} onFormula={(v, qf) => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = v; y.qf = qf; })}
                          onFx={(fx, v) => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = v; y.fx = fx; y.qf = null; })}
                          onReset={z.sv ? () => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = y.sv!.qty; y.qf = null; y.fx = originalFx(y.fx); }) : undefined} /></td>
                        <td className={clsx("px-0.5", NARROW.num)} data-label="Cena, €"><NumCell grid={{ row, col: 3 }} title={lineTitle(l.key)} note={noPrice ? t("estimates.ui.needsPrice") : null} label={`${LINE_LABEL[l.key]} · Cena`} bar={`${barName} · Cena`} money disabled={ro} flash={fl(row, "p")} vars={br.vars}
                          value={l.priceManual ? z.price : null} auto={l.priceManual ? (z.sv?.price ?? l.priceAuto) : l.price}
                          onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].price = v; if (v) x.blocks[bi].lines[l.key].needs = null; })}
                          onReset={z.sv ? () => set((x) => { const y = x.blocks[bi].lines[l.key]; y.price = y.sv!.price; }) : undefined} /></td>
                        {showDisc && <td className={clsx("px-0.5", NARROW.num)} data-label="Atlaide"><NumCell grid={{ row, col: 4 }} label={`${LINE_LABEL[l.key]} · Atlaide`} suffix="%" plain disabled={ro} value={z.discount}
                          auto={z.sv ? z.sv.discount : l.discountManual ? undefined : l.discount} max={100} unitText="%" onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].discount = v; })} /></td>}
                        <td className={clsx("px-2 text-right font-medium tabular-nums transition-colors", NARROW.num, "max-sm:py-1", fl(row, "t") && "bg-warn/20", l.qty === 0 && "text-muted")} data-label="Kopā, €">{eur(l.total)}</td>
                        {del && <td className={clsx("text-center", NARROW.del)}>{l.qty > 0 && <RowDel label={t("estimates.win.clearLine")} onSelect={() => select({ pi, bi, key: l.key })} onRemove={() => set((x) => { const y = x.blocks[bi].lines[l.key]; y.qty = 0; y.qf = null; })} />}</td>}
                      </tr>
                    );
                  })}
                  {p.extras.map((e, ei) => attachedTo(p, e) === bi && <ExtraRow key={e.id} e={e} ei={ei} {...props} isSel={isSel({ pi, ei })} />)}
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
            <table className={clsx("w-full table-fixed border-collapse text-small", NARROW.table)}>
              {cols}{head()}
              <tbody className={NARROW.body}>
                {blinds.map(({ e, ei }) => <ExtraRow key={e.id} blind e={e} ei={ei} {...props} isSel={isSel({ pi, ei })} />)}
              </tbody>
            </table>
          </div>
        )}

        {p.blocks.length === 0 && blinds.length === 0 && <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-small text-muted">{t("estimates.win.empty")}</p>}

        {!ro && (
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 self-start rounded-lg border border-dashed border-line px-1.5 py-1 text-small text-ink-2">
            <Menu label={t("estimates.win.addLineHint")} className="min-h-8 rounded-md px-2 text-small text-ink-2 hover:text-ink" items={[
              { label: t("estimates.win.qTiebacks"), onClick: () => addQuick(0) },
              { label: t("estimates.win.qHooks"), onClick: () => addQuick(1) },
              { label: t("estimates.win.qTassels"), onClick: () => addQuick(2) },
              { label: t("estimates.win.qEmpty"), onClick: () => addQuick(-1) },
            ]}><span>+ {t("estimates.win.addLine")} <span aria-hidden className="text-micro">▾</span></span></Menu><Dot />
            <AddBtn onClick={() => addBlock("tulle")}>{t("estimates.win.addTulle")}</AddBtn><Dot />
            <AddBtn onClick={() => addBlock("curtain")}>{t("estimates.win.addCurtain")}</AddBtn><Dot />
            <AddBtn onClick={() => addBlock("roman")}>{t("estimates.win.addRoman")}</AddBtn><Dot />
            <AddBtn onClick={addBlind}>{t("estimates.win.addBlind")}</AddBtn>
          </div>
        )}

        {/* ---- «Карниз и монтаж» of this window */}
        <div className="rounded-xl border border-line/80 bg-stone/30 px-2 pb-1 pt-1.5" data-rails="">
          <button type="button" aria-expanded={props.extrasOpen} onClick={() => props.onExtrasOpen(!props.extrasOpen)}
            className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-stone/70">
            <span aria-hidden className="w-4 text-muted">{props.extrasOpen ? "▾" : "▸"}</span>
            <span className="text-body font-semibold">{t("estimates.win.railsTitle")}</span>
            {!props.extrasOpen && <span className="truncate text-small text-muted">{rails.map(({ e }) => e.name).filter(Boolean).concat(props.montageOn && pr.montage ? ["Montāža"] : []).join(", ")}</span>}
            <span className="flex-1" />
            <b className="text-body tabular-nums">{eur(railsTotal)}</b>
          </button>
          {props.extrasOpen && (
            <>
              <table className={clsx("mt-0.5 w-full table-fixed border-collapse text-small", NARROW.table)}>
                {cols}{head()}
                <tbody className={NARROW.body}>
                  {rails.map(({ e, ei }) => <ExtraRow key={e.id} e={e} ei={ei} {...props} isSel={isSel({ pi, ei })} />)}
                  <MontageRow {...props} />
                </tbody>
              </table>
              {!ro && (
                <div className="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
                  <AddBtn onClick={() => props.addExtra()}>{t("estimates.win.addToRails")}</AddBtn>
                  <AddBtn onClick={() => props.addExtra(true)}>{t("estimates.ui.addRail")}</AddBtn>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** «Сборка 1:2 ▾»: the usual ratios and «Своя…»; the default greyed «по умолч.», a changed one «изменено · вернуть». */
function FoldSelect({ value, isDefault, ro, onChange }: { value: number; isDefault: boolean; ro: boolean; onChange: (v: number | null) => void }) {
  const [own, setOwn] = useState(false);
  const known = FOLDS.some((f) => Math.abs(f - value) < 1e-9);
  return (
    <span className="inline-flex items-center gap-1.5" title={t("estimates.win.foldHint")} data-fold="">
      <label className="inline-flex items-center gap-1">
        <span className="text-muted">{t("estimates.ui.fold")}</span>
        {own
          ? <span className="w-16"><NumCell look="box" label={t("estimates.ui.fold")} disabled={ro} value={value} min={1} max={6} onChange={(v) => { setOwn(false); if (v) onChange(v); }} /></span>
          : <select aria-label={t("estimates.ui.fold")} disabled={ro} value={known ? String(value) : "x"}
              onChange={(e) => { if (e.target.value === "own") setOwn(true); else if (e.target.value !== "x") onChange(Number(e.target.value)); }}
              className={clsx("cursor-pointer rounded-md border bg-white px-1.5 py-0.5 font-semibold tabular-nums hover:border-ink focus:border-ink focus:outline-none disabled:cursor-default", isDefault ? "border-line text-ink-2" : "border-warn/60 text-ink")}>
              {!known && <option value="x">{foldText(value)}</option>}
              {FOLDS.map((f) => <option key={f} value={String(f)}>{foldText(f)}</option>)}
              <option value="own">{t("estimates.win.foldOwn")}</option>
            </select>}
      </label>
      {isDefault
        ? <span className="text-micro text-muted">{t("estimates.win.foldDefault")}</span>
        : !ro && <button type="button" className="whitespace-nowrap text-micro text-warn-text hover:text-ink" onClick={() => onChange(null)}>{t("estimates.ui.changed")} · <span className="underline underline-offset-2">{t("estimates.win.foldBack")}</span></button>}
    </span>
  );
}

/** A row of «Карниз и монтаж» or of «Žalūzijas» (an extra line of the window). */
function ExtraRow({ e, ei, blind, isSel, p, pi, pr, ro, set, select, pickExtra, openSupplier, removeExtra, showDisc, flash, hl, qRows, onQuestions, oldRules }: WindowProps & { e: ExtraInput; ei: number; blind?: boolean; isSel: boolean }) {
  const er = pr.extras[ei];
  const row = rowKey.extra(p, e);
  const fl = (c: string) => flash.has(`${row}#${c}`);
  const metres = isMetres(e.unit);
  const why = lineHint({ why: e.why, qty: er?.qty ?? e.qty ?? 0, price: e.price, discount: e.discount, total: er?.total ?? 0, qtyHand: e.qty !== null, priceHand: true,
    sysQty: e.sv?.qty ?? er?.qtyAuto ?? null, sysPrice: e.sv?.price ?? null, fx: e.fx, unit: e.unit, metres, oldRules: oldRules?.has(row) });
  return (
    <tr className={clsx("group border-t border-line/70", NARROW.row, blind && "align-top", isSel && "bg-ink/[0.04]", hl === row && "bg-warn/15")} data-line-row={row}>
      <td className={clsx("relative px-0.5 py-0.5", NARROW.name)}>
        <QDot qs={qRows.get(row)} onOpen={() => onQuestions(row)} />
        <TextCell grid={{ row, col: 0 }} label="Nosaukums" list="est-extras" disabled={ro} value={e.name} onChange={(v) => set((x) => { if (blind) x.extras[ei].name = v; else pickExtra(x.extras[ei], v); })} />
        {blind && (
          <button type="button" disabled={ro} onClick={() => openSupplier(ei)}
            className={clsx("mt-0.5 block max-w-full truncate px-2 text-left text-micro hover:underline", !e.supplier ? "text-primary" : e.supplier.source === "live" || e.supplier.source === "pricelist" ? "text-muted" : "text-warn-text")}>
            {e.supplier ? (e.supplier.supplier === "anwis" ? sourceText(e.supplier) : `${e.supplier.supplier === "zaluzi" ? "ZALUZI.LV" : "Dextera"} · ${sourceText(e.supplier)}`) : t("suppliers.dlg.open")}
          </button>
        )}
      </td>
      <td className={clsx("px-0.5", NARROW.kind)}><TextCell grid={{ row, col: 1 }} label="Veids" disabled={ro} value={e.variant} onChange={(v) => set((x) => { x.extras[ei].variant = v; })} /></td>
      <td className={clsx("px-0.5", NARROW.num)} data-label="Skaits"><NumCell grid={{ row, col: 2 }} title={e.name || "Skaits"} line={e.sv?.k === "rail" ? "rail" : e.sv?.k ?? "extra"} why={why} label="Skaits" bar={`${windowTitle(pi)} · ${e.name.trim() || "—"} · Skaits`} disabled={ro} value={e.qty !== null && er ? er.qty : e.qty} auto={e.sv?.qty ?? er?.qtyAuto ?? undefined}
        show={metres ? "m" : "pcs"} flash={fl("q")} vars={pr.vars} unitText={e.unit}
        unit={<select aria-label={t("estimates.ui.unit")} disabled={ro} value={e.unit} onChange={(ev) => set((x) => { x.extras[ei].unit = ev.target.value; })}
          className="w-11 cursor-pointer appearance-none rounded-md border border-transparent bg-transparent px-0.5 py-1 text-micro text-muted hover:border-line focus:border-ink focus:outline-none">
          {[...new Set([e.unit, ...UNITS])].map((u) => <option key={u} value={u}>{u}</option>)}
        </select>}
        onChange={(v) => set((x) => { x.extras[ei].qty = v; })} f={er?.f} shown={er?.qty}
        onFormula={(v, qf) => set((x) => { x.extras[ei].qty = v; x.extras[ei].qf = qf; })}
        onFx={(fx, v) => set((x) => { x.extras[ei].qty = v; x.extras[ei].fx = fx; x.extras[ei].qf = null; })}
        onReset={e.sv ? () => set((x) => { const z = x.extras[ei]; z.qty = z.sv!.qty; z.qf = null; z.fx = originalFx(z.fx); }) : undefined} /></td>
      <td className={clsx("px-0.5", NARROW.num)} data-label="Cena, €"><NumCell grid={{ row, col: 3 }} title="Cena" label="Cena" bar={`${windowTitle(pi)} · ${e.name.trim() || "—"} · Cena`} money disabled={ro} value={e.price} auto={e.sv?.price} flash={fl("p")} vars={pr.vars} note={e.needs === "price" && !e.price ? t("estimates.ui.needsPrice") : null}
        onChange={(v) => set((x) => { x.extras[ei].price = v ?? 0; if (v) x.extras[ei].needs = null; })}
        onReset={e.sv ? () => set((x) => { x.extras[ei].price = x.extras[ei].sv!.price; }) : undefined}
        {...(blind ? { f: er?.priceF ?? undefined, shown: e.price, onFx: (fx: Fx, v: number) => set((x) => { const z = x.extras[ei]; z.price = v; if (z.supplier) z.supplier.fx = fx; }) } : {})} /></td>
      {showDisc && <td className={clsx("px-0.5", NARROW.num)} data-label="Atlaide"><NumCell grid={{ row, col: 4 }} label="Atlaide" suffix="%" plain disabled={ro} value={e.discount || null} auto={0} max={100} unitText="%" onChange={(v) => set((x) => { x.extras[ei].discount = v ?? 0; })} /></td>}
      <td className={clsx("px-2 text-right font-medium tabular-nums transition-colors", NARROW.num, "max-sm:py-1", fl("t") && "bg-warn/20")} data-label="Kopā, €">{eur(er?.total ?? 0)}</td>
      {!ro && <td className={clsx("py-1 text-center", NARROW.del)}><RowDel onSelect={() => select({ pi, ei })} onRemove={() => removeExtra(ei)} /></td>}
    </tr>
  );
}

/** «Montāža» of the window, read like the other rows: «7,56 м × 16,00 €/м = 120,96 €»; the sum can be typed over. */
function MontageRow({ p, pi, pr, ro, set, montageOn, showDisc, flash, hl, qRows, onQuestions, oldRules }: WindowProps) {
  const row = rowKey.montage(p);
  const why = lineHint({ why: p.montage.why, qty: 1, price: pr.montage, total: pr.montage, qtyHand: false, priceHand: p.montage.price !== null, sysPrice: p.montage.sv ?? pr.montageAuto,
    fx: p.montage.fx ?? null, unit: "", metres: false, sum: true, oldRules: oldRules?.has(row) });
  const fx = pr.montageF?.fx ?? null;
  // the metres and the rate of the first term of the formula («{M} × {r}», «{C} × {x}»)
  const m = fx ? (fx.v.M ?? fx.v.C ?? null) : null;
  const rate = fx ? (fx.v.r ?? fx.v.x ?? null) : null;
  const one = !!fx && /^\{[MC]\} × \{[rx]\}$/.test(fx.t);
  return (
    <tr className={clsx("border-t border-line/70", NARROW.row, hl === row && "bg-warn/15")} data-line-row={row}>
      <td className={clsx("relative px-2 py-1 text-small", NARROW.name)}><QDot qs={qRows.get(row)} onOpen={() => onQuestions(row)} />Montāža</td>
      <td className={clsx("px-0.5", NARROW.kind)}>
        <select aria-label={t("estimates.ui.montageKind")} disabled={ro || !montageOn} value={p.montage.kind} onChange={(e) => set((x) => { x.montage.kind = e.target.value as PositionInput["montage"]["kind"]; x.montage.price = null; })}
          className="w-full cursor-pointer rounded-md border border-transparent bg-transparent px-1.5 py-1 text-small text-ink-2 hover:border-line focus:border-ink focus:outline-none disabled:cursor-default disabled:text-muted">
          <option value="curtain">{t("estimates.ui.montageCurtain")}</option><option value="blinds">{t("estimates.ui.montageBlinds")}</option><option value="none">{t("estimates.ui.montageNone")}</option>
        </select>
      </td>
      <td className={clsx("px-2 text-right tabular-nums text-ink-2", NARROW.num, "max-sm:py-1")} data-label="Skaits" data-montage-qty="">{montageOn && m !== null && pr.montage ? <>{qtyText(m, true)} <span className="text-micro text-muted">{t("estimates.unit.m")}</span></> : ""}</td>
      <td className={clsx("px-2 text-right tabular-nums text-ink-2", NARROW.num, "max-sm:py-1")} data-label="Cena, €" data-montage-rate="">{montageOn && rate !== null && pr.montage ? <>{rate.toFixed(2).replace(".", ",")} <span className="text-micro text-muted">{t("estimates.unit.perM")}</span>{!one && "…"}</> : ""}</td>
      {showDisc && <td className={NARROW.hide} />}
      <td className={clsx("px-0.5", NARROW.num)} data-label="Kopā, €">
        {montageOn
          ? <NumCell grid={{ row, col: 3 }} title={t("estimates.line.montage")} line="montage" why={why} label={t("estimates.ui.montagePrice")} bar={`${windowTitle(pi)} · Montāža`} money disabled={ro} value={p.montage.price !== null ? pr.montage : null} auto={p.montage.sv ?? pr.montageAuto}
              className="font-medium" unit="€" flash={flash.has(`${row}#t`)} vars={pr.vars}
              onChange={(v) => set((x) => { x.montage.price = v; })} f={pr.montageF} shown={pr.montage}
              onFormula={(v, qf) => set((x) => { x.montage.price = v; if (qf) x.montage.qf = qf; else delete x.montage.qf; })}
              onFx={(fx2, v) => set((x) => { x.montage.price = v; x.montage.fx = fx2; delete x.montage.qf; })}
              onReset={p.montage.sv !== undefined ? () => set((x) => { x.montage.price = x.montage.sv ?? null; delete x.montage.qf; const o = originalFx(x.montage.fx); if (o) x.montage.fx = o; }) : undefined} />
          : <span className="block px-2 text-right text-muted">Bez montāžas</span>}
      </td>
      {!ro && <td className={NARROW.del} />}
    </tr>
  );
}

function AddBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <button type="button" className="min-h-8 rounded-md px-2 text-small text-ink-2 hover:bg-stone hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink" onClick={onClick}>+ {children}</button>;
}
const Dot = () => <span aria-hidden className="text-muted">·</span>;
const Sep = () => <span aria-hidden className="text-muted">·</span>;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-0.5 text-micro text-muted">{label}{children}</label>;
}

const chipCls = (on: boolean) => clsx("inline-flex min-h-7 items-center whitespace-nowrap rounded-full border px-2 text-micro tabular-nums disabled:cursor-default disabled:opacity-60",
  on ? "border-ink bg-ink text-white" : "border-line bg-white text-ink-2 hover:border-ink hover:text-ink");

/**
 * The chips at the fabric of a product (owner 16.12): «рисунок +0,50» (a suggested curtain: the fill adds the repeat once), «−50 %» on
 * tulle (the fabric line's discount), «Сохранить в прайс» when the price was typed for a fabric the price list has no price for.
 */
function FabricChips({ p, pr, bi, ro, busy, set, catalog, onPattern, onSavePrice }: WindowProps & { bi: number }) {
  const b = p.blocks[bi];
  const pat = patternOf(p, bi);
  const fl = pr.blocks[bi]?.lines.find((l) => l.key === "fabric");
  const half = !!fl && Math.abs(fl.discount - TULLE_HALF) < 1e-9;
  const save = !ro && catalog && onSavePrice ? priceToSave(b, catalog) : null;
  // a supplier fabric with a price for a cut AND a roll (owner 18.12): «срез» by default, «рулон» puts the roll's price in the line
  const cr = !ro && catalog && b.lines.fabric.name ? cutRollOf(findItem(catalog, ["fabric"], b.lines.fabric.name)?.data) : null;
  const onRoll = !!cr && !!fl && fl.price === cr.roll && b.lines.fabric.price !== null;
  if (pat === null && !hasHalfChip(b) && !save && !cr) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-fabric-chips="">
      {cr && (
        <span className="inline-flex items-center gap-0.5" role="group" aria-label={t("estsup.line.label")} title={t("estsup.line.hint")} data-cut-roll="">
          <button type="button" aria-pressed={!onRoll} disabled={busy} className={chipCls(!onRoll)} onClick={() => set((x) => { x.blocks[bi].lines.fabric.price = null; })}>{t("estsup.line.cut")}</button>
          <button type="button" aria-pressed={onRoll} disabled={busy} className={chipCls(onRoll)} onClick={() => set((x) => { x.blocks[bi].lines.fabric.price = cr.roll; })}>{t("estsup.line.roll")}</button>
        </span>
      )}
      {pat !== null && onPattern && (
        <button type="button" aria-pressed={pat} disabled={ro || busy} className={chipCls(pat)} title={t("estux.pattern.hint")} data-chip="pattern"
          onClick={() => onPattern(bi, !pat)}>{t("estux.pattern.label")}</button>
      )}
      {hasHalfChip(b) && (
        <button type="button" aria-pressed={half} disabled={ro} className={chipCls(half)} title={t("estux.half.hint")} data-chip="half"
          onClick={() => set((x) => { x.blocks[bi].lines.fabric.discount = half ? 0 : TULLE_HALF; })}>−{TULLE_HALF} %</button>
      )}
      {save && (
        <button type="button" className="inline-flex min-h-7 items-center whitespace-nowrap rounded-full border border-dashed border-ink/40 px-2 text-micro text-ink hover:border-ink hover:bg-stone"
          title={t("estux.toPrices.hint", { name: save.name, price: eur(save.price) })} data-chip="to-prices"
          onClick={() => onSavePrice!(bi, save.name, save.price)}>{t("estux.toPrices.label")}</button>
      )}
    </span>
  );
}

/** «3,00 · 3,50 · 4,00» at the work line of a curtain: the owner's sewing rates, one click puts it into the price (never chosen by itself). */
function RateChips({ price, ro, onPick }: { price: number; ro: boolean; onPick: (cents: number) => void }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" role="group" aria-label={t("estux.rate.label")} title={t("estux.rate.hint")} data-rate-chips="">
      {WORK_RATES.map((c) => (
        <button key={c} type="button" tabIndex={-1} aria-pressed={price === c} disabled={ro} className={chipCls(price === c)} onClick={() => onPick(c)}>{num2(c)}</button>
      ))}
    </span>
  );
}
