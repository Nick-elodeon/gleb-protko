"use client";
/**
 * «Прайс для смет»: the supplier price formulas (owner 18.12). `SupplierPanel` — one formula for all rows of a supplier with a
 * «было → стало» preview; `PriceFx` — the formula of ONE row (any tab) with the live result; `RollCutCells` — «Цена за рулон» /
 * «Цена за срез» (the supplier's purchase price and the sell price the formula gives); `ChangedMark` — «изменено · вернуть расчёт».
 * The server (api/estimates/catalog/supplier) does the saving; saved estimates are never changed.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { CatalogRow } from "@/lib/estimates/service";
import { DEFAULT_SUPPLIER_RULE, formulaFor, formulaProblem, priceRow, type PlanRow, type SupplierRule } from "@/lib/estimates/supplier-price/price";
import { wordsFormula } from "@/lib/estimates/formulas/display";
import { NumCell } from "./fields";
import { t } from "@/i18n";

const eur = (c: number | null | undefined) => (c === null || c === undefined ? "—" : fmtMoney(c, { decimals: "always" }));
const numOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export type Rules = Record<string, SupplierRule>;
type Preview = { rows: PlanRow[]; change: number; keep: number };
/** A row with no sell price at all (the supplier has no rule yet): price, roll sell and cut sell are all empty. */
export const noSellPrice = (x: CatalogRow) => x.price === null && numOf(x.data.rollSellCents) === null && numOf(x.data.cutSellCents) === null;
const label = (key: string, rules: Rules) => rules[key]?.label ?? key.charAt(0).toUpperCase() + key.slice(1);

/** The supplier's card above the table: «Наценка ×» is an inline field (Enter / leaving it saves); the dialog is behind «Подробнее». */
export function SupplierPanel({ items, rules, canWrite, onRules, onItems, active, onPick }: { items: CatalogRow[]; rules: Rules; canWrite: boolean; onRules: (r: Rules) => void; onItems: () => void; active?: string | null; onPick?: (k: string | null) => void }) {
  const keys = useMemo(() => [...new Set(items.map((x) => x.data.supplier).filter((s): s is string => typeof s === "string"))], [items]);
  const [open, setOpen] = useState<string | null>(null);
  if (!keys.length) return null;
  return (
    <div className="flex flex-wrap gap-2" data-supplier-panel="">
      {keys.map((k) => {
        const mine = items.filter((x) => x.data.supplier === k && x.active);
        const n = mine.length;
        const r = rules[k];
        const empty = mine.filter(noSellPrice).length;
        const custom = !!r && wordsFormula(r.text) !== wordsFormula(DEFAULT_SUPPLIER_RULE.text);
        return (
          <div key={k} className={clsx("card flex w-full flex-col gap-1 px-3 py-2 text-small sm:w-auto sm:min-w-[20rem]", active === k && "border-ink")} data-supplier={k}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" className="font-semibold hover:underline" aria-pressed={active === k} onClick={() => onPick?.(active === k ? null : k)} data-supplier-pick="">{label(k, rules)}</button>
              <span className="text-muted">{t("estsup.panel.count", { n })}</span>
              {custom && r && <span className="font-mono">{t("estsup.panel.sellIs", { f: wordsFormula(r.text).replace(/коэффициент/g, String(r.coef).replace(".", ",")) })}</span>}
              {!r && empty > 0 && <span className="text-warn-text" data-no-rule="">{t("estsup.panel.noSell", { n: empty, total: n })}</span>}
              {canWrite && <button type="button" className="btn-quiet ml-auto px-1 underline underline-offset-2" onClick={() => setOpen(k)} data-rule-more="">{t("estsup.inline.more")}</button>}
            </div>
            {canWrite ? <InlineMarkup supplier={k} rows={mine} rule={r} onApplied={(rs) => { onRules(rs); onItems(); }} />
              : r && !custom && <span className="font-mono">{t("estsup.panel.sellIs", { f: wordsFormula(r.text).replace(/коэффициент/g, String(r.coef).replace(".", ",")) })}</span>}
          </div>
        );
      })}
      {open && <RuleDialog supplier={open} items={items} rule={rules[open]} name={label(open, rules)} onClose={() => setOpen(null)} onApplied={(rs) => { onRules(rs); onItems(); }} />}
    </div>
  );
}

const coefText = (c: number | undefined) => (c === undefined ? "" : String(c).replace(".", ","));

/** «Наценка ×» [ 3 ] and the live line «Закупка → продажа» of the supplier's first row that has a purchase price. */
function InlineMarkup({ supplier, rows, rule, onApplied }: { supplier: string; rows: CatalogRow[]; rule?: SupplierRule; onApplied: (r: Rules) => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState(coefText(rule?.coef));
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => { setDraft(toDraft(rule?.coef)); }, [rule?.coef]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Display/input only: «в N раз» = the coefficient itself; «+N %» = coef 1 + N/100. The stored value is always the coefficient. */
  const [mode, setMode] = useState<"times" | "pct">("times");
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const toDraft = (coef: number | undefined) => (coef === undefined ? "" : mode === "pct" ? String(round((coef - 1) * 100)).replace(".", ",") : coefText(coef));
  const num = Number(draft.replace(",", "."));
  const c = mode === "pct" ? round(1 + num / 100) : num;
  const valid = draft.trim() !== "" && Number.isFinite(num) && c > 0;
  const switchMode = (m: "times" | "pct") => {
    if (m === mode) return;
    const cur = valid ? c : rule?.coef;
    setMode(m);
    setDraft(cur === undefined ? "" : m === "pct" ? String(round((cur - 1) * 100)).replace(".", ",") : coefText(cur));
  };
  const text = wordsFormula((rule ?? DEFAULT_SUPPLIER_RULE).text);
  const sample = rows.find((x) => x.cost !== null || numOf(x.data.rollBuyCents) !== null || numOf(x.data.cutBuyCents) !== null);
  const buy = sample ? (sample.cost ?? numOf(sample.data.cutBuyCents) ?? numOf(sample.data.rollBuyCents)) : null;
  const live = valid && sample ? priceRow(sample.data, sample.cost, text, c) : null;
  const send = (r: { text: string; coef: number }) => api<{ change: number; rules: Rules }>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "apply", supplier, rule: r } });
  const commit = async () => {
    if (!valid) { setDraft(toDraft(rule?.coef)); return; }
    if (c === rule?.coef || lock.current) return;
    lock.current = true;
    const prev = rule ? { text: rule.text, coef: rule.coef } : null;
    setBusy(true);
    try {
      const r = await send({ text, coef: c });
      onApplied(r.rules);
      const msg = t("estsup.inline.done", { n: r.change });
      if (prev) toast.undo(msg, async () => { const b = await send(prev); onApplied(b.rules); }); else toast.ok(msg);
    } catch (e) { toast.error(e); setDraft(toDraft(rule?.coef)); } finally { lock.current = false; setBusy(false); }
  };
  return (
    <div className="space-y-1" data-inline-markup="">
      <div className="flex flex-wrap items-center gap-2"><label className="flex items-center gap-2"><span className="font-semibold">{t(mode === "pct" ? "estsup.inline.labelPct" : "estsup.inline.label")}</span>
        <input className="input w-20 text-right tabular-nums" inputMode="decimal" value={draft} disabled={busy} placeholder={t("estsup.inline.placeholder")} aria-label={t(mode === "pct" ? "estsup.inline.labelPct" : "estsup.inline.label")}
          aria-invalid={draft.trim() !== "" && !valid ? true : undefined}
          onChange={(e) => setDraft(e.target.value)} onBlur={() => void commit()}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setDraft(toDraft(rule?.coef)); e.currentTarget.blur(); } }} data-markup-input="" /></label>
        <div role="group" aria-label={t("estsup.inline.modeLabel")} className="inline-flex overflow-hidden rounded-lg border border-line text-micro" data-markup-mode="">
          {(["times", "pct"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => switchMode(m)}
              className={mode === m ? "min-h-9 bg-ink px-2.5 text-white" : "min-h-9 px-2.5 text-ink-2 hover:bg-stone"}>{t(m === "times" ? "estsup.inline.modeTimes" : "estsup.inline.modePct")}</button>
          ))}
        </div>
        <button type="button" className="btn-ghost min-h-9" disabled={busy || !valid} onMouseDown={(e) => e.preventDefault()} onClick={() => void commit()} data-markup-apply="">{t("estsup.inline.apply")}</button>
      </div>
      {live?.price != null && buy !== null && <p className="text-muted" aria-live="polite" data-markup-live="">{t("estsup.inline.live", { buy: eur(buy), sell: eur(live.price) })}</p>}
      <p className="text-micro text-muted">{t("estsup.inline.manual")}</p>
    </div>
  );
}

function RuleDialog({ supplier, items, rule, name, onClose, onApplied }: { supplier: string; items: CatalogRow[]; rule?: SupplierRule; name: string; onClose: () => void; onApplied: (r: Rules) => void }) {
  const toast = useToast();
  const [text, setText] = useState(wordsFormula((rule ?? DEFAULT_SUPPLIER_RULE).text));
  const [coef, setCoef] = useState(String(rule?.coef ?? 3).replace(".", ","));
  const [pv, setPv] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState(() => wordsFormula((rule ?? DEFAULT_SUPPLIER_RULE).text) !== wordsFormula(DEFAULT_SUPPLIER_RULE.text));
  const c = Number(coef.replace(",", "."));
  const bad = formulaProblem(text) ? t("estsup.fx.bad") : !(c > 0) ? t("estsup.badCoef") : null;
  const rows = items.filter((x) => x.data.supplier === supplier && x.active);
  const sample = rows.find((x) => numOf(x.data.rollBuyCents) !== null) ?? rows[0];
  const live = !bad && sample ? priceRow(sample.data, sample.cost, text, c) : null;
  const body = { supplier, rule: { text, coef: c } };
  const check = async () => { setBusy(true); try { setPv(await api<Preview>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "preview", ...body } })); } catch (e) { toast.error(e); } finally { setBusy(false); } };
  /** The «было → стало» appears by itself whenever the value reads: one click on «Применить» is enough. */
  useEffect(() => {
    if (bad) return;
    let live = true;
    const id = setTimeout(() => { api<Preview>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "preview", supplier, rule: { text, coef: c } } }).then((r) => { if (live) setPv(r); }).catch(() => {}); }, 250);
    return () => { live = false; clearTimeout(id); };
  }, [text, c, bad, supplier]);
  const apply = async () => {
    setBusy(true);
    try { const r = await api<Preview & { rules: Rules }>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "apply", ...body } }); toast.ok(t("estsup.rule.done", { n: r.change })); onApplied(r.rules); onClose(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const changes = pv?.rows.filter((r) => r.state === "change") ?? [];
  return (
    <Dialog open onClose={onClose} title={t("estsup.panel.title", { name })} description={t("estsup.panel.hint")} size="lg"
      footer={<><button type="button" className="btn-ghost" onClick={onClose}>{t("estsup.rule.cancel")}</button>
        <button type="button" className="btn-ghost" disabled={!!bad || busy} onClick={() => void check()} data-rule-check="">{t("estsup.rule.check")}</button>
        <button type="button" className="btn-primary" disabled={!!bad || busy || (!!pv && !changes.length)} onClick={() => void apply()} data-rule-apply="">{pv ? t("estsup.rule.apply", { n: changes.length }) : t("estsup.rule.applyPlain")}</button></>}>
      <div className="space-y-3 text-small">
        <label className="block max-w-[16rem]"><span className="label">{t("estsup.rule.coef")}</span>
          <input autoFocus className="input w-full" inputMode="decimal" value={coef} aria-invalid={!(c > 0) ? true : undefined} onChange={(e) => { setCoef(e.target.value); setPv(null); }} data-rule-coef="" /></label>
        {!custom ? <button type="button" className="btn-quiet px-0 underline underline-offset-2" onClick={() => setCustom(true)} data-rule-custom="">{t("estsup.rule.custom")}</button> : (
          <>
            <label className="block"><span className="label">{t("estsup.rule.formula")}</span>
              <input className="input w-full font-mono" value={text} aria-invalid={bad && text ? true : undefined} onChange={(e) => { setText(e.target.value); setPv(null); }} data-rule-formula="" /></label>
            <p className="text-micro text-muted">{t("estsup.rule.words")}</p>
          </>
        )}
        {bad && text && <p className="text-bad-text" role="alert">{bad}</p>}
        {live?.price != null && sample && <p data-rule-example="">{t("estsup.rule.example", { name: sample.name, buy: eur(sample.cost), sell: eur(live.price) })}</p>}
        {pv && (
          <div data-rule-preview="">
            <p className="mb-1 text-muted">{changes.length ? t("estsup.rule.summary", { n: changes.length, k: pv.keep, s: pv.rows.length - changes.length - pv.keep }) : t("estsup.rule.nothing")}</p>
            {!!changes.length && (
              <table className="w-full text-small"><thead><tr className="text-left text-micro text-muted"><th className="py-1">{t("estimates.prices.name")}</th><th className="text-right">{t("estsup.rule.was")}</th><th className="text-right">{t("estsup.rule.now")}</th></tr></thead>
                <tbody>{changes.slice(0, 12).map((r) => <tr key={r.id} className="border-t border-line"><td className="py-1">{r.name}</td><td className="text-right tabular-nums text-muted">{eur(r.from)}</td><td className="text-right tabular-nums">{eur(r.to)}</td></tr>)}</tbody></table>
            )}
            {changes.length > 12 && <p className="text-micro text-muted">{t("estsup.rule.more", { n: changes.length - 12 })}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** «fx» next to a price: the formula of this row, with the live result. */
export function PriceFx({ x, rules, canCost, onItem }: { x: CatalogRow; rules: Rules; canCost: boolean; onItem: (r: CatalogRow) => void }) {
  const [open, setOpen] = useState(false);
  if (!canCost) return null;
  const own = typeof x.data.priceFormula === "string" && x.data.priceFormula.trim() !== "";
  return (
    <>
      <button type="button" className={clsx("rounded px-1 font-mono text-micro italic", own ? "bg-ink text-white" : "text-muted hover:bg-stone hover:text-ink")} aria-label={`${t("estsup.fx.button")}: ${x.name}`}
        title={t("estsup.fx.button")} onClick={() => setOpen(true)} data-price-fx="">fx</button>
      {open && <FxDialog x={x} rules={rules} onClose={() => setOpen(false)} onItem={onItem} />}
    </>
  );
}

function FxDialog({ x, rules, onClose, onItem }: { x: CatalogRow; rules: Rules; onClose: () => void; onItem: (r: CatalogRow) => void }) {
  const toast = useToast();
  const f = formulaFor(x.data, rules);
  const sup = typeof x.data.supplier === "string" ? rules[x.data.supplier] : undefined;
  const own = typeof x.data.priceFormula === "string" && x.data.priceFormula.trim() ? (x.data.priceFormula as string) : null;
  const [text, setText] = useState(f ? wordsFormula(f.text) : "");
  const [busy, setBusy] = useState(false);
  const coef = f?.coef ?? sup?.coef ?? 1;
  const bad = formulaProblem(text);
  const p = !bad ? priceRow(x.data, x.cost, text, coef) : null;
  const noBuy = x.cost === null && numOf(x.data.rollBuyCents) === null;
  const save = async (v: string | null) => {
    setBusy(true);
    try { const r = await api<{ item: CatalogRow }>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "row", id: x.id, text: v } }); onItem(r.item); toast.ok(t("estsup.fx.saved")); onClose(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title={t("estsup.fx.title", { name: x.name })} description={t("estsup.fx.hint")} size="md"
      footer={<>{own && sup && <button type="button" className="btn-quiet" disabled={busy} onClick={() => void save(null)}>{t("estsup.fx.useSupplier")}</button>}
        <button type="button" className="btn-primary" disabled={!!bad || busy || p?.price == null} onClick={() => void save(text)} data-fx-save="">{t("estsup.fx.save")}</button></>}>
      <div className="space-y-2 text-small">
        <input autoFocus className="input w-full font-mono" aria-label={t("estsup.fx.title", { name: x.name })} value={text} aria-invalid={bad && text ? true : undefined}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !bad && p?.price != null) void save(text); }} data-fx-input="" />
        <p aria-live="polite" data-fx-result="">{noBuy ? <span className="text-warn-text">{t("estsup.fx.noBuy")}</span> : bad && text ? <span className="text-bad-text">{t("estsup.fx.bad")}</span> : <>{t("estsup.fx.result")}: <b>{eur(p?.price)}</b></>}</p>
        {!own && sup && <p className="text-micro text-muted">{t("estsup.fx.bySupplier", { f: wordsFormula(sup.text) })}</p>}
      </div>
    </Dialog>
  );
}

/** «Цена за рулон» and «Цена за срез»: the supplier's purchase price (cost right) and the sell price of each. */
export function RollCutCells({ x, canCost, ro, onItem }: { x: CatalogRow; canCost: boolean; ro: boolean; onItem: (r: CatalogRow) => void }) {
  const toast = useToast();
  const roll = numOf(x.data.rollBuyCents), cut = numOf(x.data.cutBuyCents);
  const none = roll === null && cut === null && typeof x.data.supplier !== "string";
  const save = async (k: "roll" | "cut", v: number | null) => {
    try { const r = await api<{ item: CatalogRow }>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "buy", id: x.id, [k]: v } }); onItem(r.item); } catch (e) { toast.error(e); }
  };
  const cell = (k: "roll" | "cut", buy: number | null, sell: number | null) => (
    <td className="w-28 px-2 align-top" data-col={k}>
      {none ? <span className="text-muted">—</span> : (
        <>
          <div className="text-right tabular-nums" title={t("estsup.sellPrice")}>{sell !== null ? eur(sell) : k === "cut" && buy === null ? <span className="text-muted" data-no-cut="">{t("estsup.notInPrice")}</span> : "—"}</div>
          {k === "cut" && buy === null && roll !== null && <div className="text-right text-micro text-muted" data-cut-missing="">{t("estsup.noCut")}</div>}
          {canCost && <NumCell label={`${t("estsup.buy")}: ${k === "roll" ? t("estsup.col.roll") : t("estsup.col.cut")}`} money disabled={ro} value={buy} onChange={(v) => { if (v !== buy) void save(k, v); }} />}
        </>
      )}
    </td>
  );
  return <>{cell("roll", roll, numOf(x.data.rollSellCents))}{cell("cut", cut, numOf(x.data.cutSellCents))}</>;
}

/** Under a price that was typed by hand over a formula: «изменено · вернуть расчёт». */
export function ChangedMark({ x, rules, ro, onItem }: { x: CatalogRow; rules: Rules; ro: boolean; onItem: (r: CatalogRow) => void }) {
  const toast = useToast();
  if (x.data.priceManual !== true || !formulaFor(x.data, rules) || ro) return null;
  return (
    <button type="button" className="whitespace-nowrap rounded px-1 text-micro text-warn-text hover:bg-stone hover:text-ink" data-price-changed=""
      onClick={async () => { try { onItem((await api<{ item: CatalogRow }>("/api/estimates/catalog/supplier", { method: "POST", body: { op: "reset", id: x.id } })).item); } catch (e) { toast.error(e); } }}>
      {t("estimates.ui.changed")} · <span className="underline underline-offset-2">{t("estimates.ui.backToCalc")}</span>
    </button>
  );
}
