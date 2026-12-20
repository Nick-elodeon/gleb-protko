"use client";
/**
 * «Прайс для смет»: the catalog and the rates the estimates are calculated with. Inline edit (each cell saves on Enter / leaving
 * it), add, remove / restore, search. Saved estimates are never changed: they carry price snapshots and their own frozen rules
 * («Обновить цены из прайса» in an estimate takes the new prices on purpose).
 */
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { Pill } from "@/components/ui";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { CatalogRow } from "@/lib/estimates/service";
import { BLOCK_KINDS, type BlockKind, type CatalogKind, type EstimateRules } from "@/lib/estimates/types";
import { NumCell, TextCell } from "./fields";
import { PriceImport } from "./price-import";
import { ChangedMark, PriceFx, RollCutCells, SupplierPanel, noSellPrice, type Rules } from "./supplier-price";
import { DEFAULT_SMART_RULES } from "@/lib/estimates/smart/rules";
import { TULLE_HALF } from "@/lib/estimates/ux-chips";
import { t } from "@/i18n";
import { useConfirm } from "@/components/ui/confirm";

type Tab = "fabric" | "tape" | "service" | "tkalns" | "roman" | "rates" | "montage" | "delivery";
const eur = (c: number | null | undefined) => (c === null || c === undefined ? "—" : fmtMoney(c, { decimals: "always" }));
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const KIND_LABEL = (k: BlockKind) => ({ tulle: t("estimates.ui.kindTulle"), curtain: t("estimates.ui.kindCurtain"), blackout: t("estimates.ui.kindBlackout"), roman: t("estimates.ui.kindRoman"), other: t("estimates.ui.kindOther") })[k];
const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
/** «С рисунком» of a fabric row: ticked / unticked here, else the fabric family's mark (IKS 968A) — what the estimate counts with. */
const patternedOf = (x: CatalogRow) => typeof x.data.patterned === "boolean" ? x.data.patterned
  : DEFAULT_SMART_RULES.families.some((f) => f.patterned && (() => { try { return new RegExp(f.pattern, "u").test(foldName(x.name)); } catch { return false; } })());
const SERVICE_KINDS: CatalogKind[] = ["service", "rail", "blind", "hardware"];
const SERVICE_LABEL = (k: string) => ({ service: t("estimates.prices.kService"), rail: t("estimates.prices.kRail"), blind: t("estimates.prices.kBlind"), hardware: t("estimates.prices.kHardware") } as Record<string, string>)[k] ?? k;

const COLS_KEY = "estimates.prices.allCols";
/** «Все колонки» of the fabric table: kept in this browser (a blocked storage just means «not kept»). */
function useAllCols(): [boolean, (v: boolean) => void] {
  const [all, setAll] = useState(false);
  useEffect(() => { try { setAll(window.localStorage.getItem(COLS_KEY) === "1"); } catch { /* storage blocked */ } }, []);
  return [all, (v) => { setAll(v); try { window.localStorage.setItem(COLS_KEY, v ? "1" : "0"); } catch { /* storage blocked */ } }];
}
/** A phone (< 640px): the fabric rows become cards. No matchMedia (tests, old browsers) = the table. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const m = window.matchMedia("(max-width: 639px)");
    const on = () => setNarrow(m.matches);
    on(); m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return narrow;
}

export function PriceScreen({ initialItems, initialRules, initialSupplierRules = {}, canWrite, canCost }: { initialItems: CatalogRow[]; initialRules: EstimateRules; initialSupplierRules?: Rules; canWrite: boolean; canCost: boolean }) {
  const toast = useToast();
  const { ask: askYes, dialog } = useConfirm();
  const [items, setItems] = useState(initialItems);
  const [rules, setRules] = useState(initialRules);
  const [supRules, setSupRules] = useState<Rules>(initialSupplierRules);
  /** A row changed by the supplier endpoints (formula, reset, purchase price). */
  const putItem = (r: CatalogRow) => setItems((xs) => xs.map((x) => (x.id === r.id ? r : x)));
  const reloadItems = async () => { try { setItems((await api<{ items: CatalogRow[] }>("/api/estimates/catalog")).items); } catch (e) { toast.error(e); } };
  const [tab, setTab] = useState<Tab>("fabric");
  const [q, setQ] = useState("");
  /** Filter of the fabric table: one supplier («Angelo ×») and / or only the rows with no sell price. */
  const [supFilter, setSupFilter] = useState<string | null>(null);
  const [noSellOnly, setNoSellOnly] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const ro = !canWrite;
  const [allCols, setAllCols] = useAllCols();
  const narrow = useNarrow();

  const patch = async (id: string, p: Record<string, unknown>) => {
    try {
      const r = await api<{ item: CatalogRow }>("/api/estimates/catalog", { method: "POST", body: { op: "update", id, ...p } });
      setItems((xs) => xs.map((x) => (x.id === id ? r.item : x)));
    } catch (e) { toast.error(e); }
  };
  /** «+ Добавить» first asks the name (no empty «Новая позиция» row is created); the position is made when the name is given. */
  const [adding, setAdding] = useState<{ kind: CatalogKind; extra: Record<string, unknown> } | null>(null);
  const [newName, setNewName] = useState("");
  const ask = (kind: CatalogKind, extra: Record<string, unknown> = {}) => { setAdding({ kind, extra }); setNewName(""); };
  const create = async (kind: CatalogKind, extra: Record<string, unknown> = {}, name = newName.trim()) => {
    if (!name) return;
    try {
      const r = await api<{ item: CatalogRow }>("/api/estimates/catalog", { method: "POST", body: { op: "create", kind, name, ...extra } });
      setItems((xs) => [r.item, ...xs]);
      setQ(""); setAdding(null); setNewName("");
    } catch (e) { toast.error(e); }
  };
  /** «−50 % всем найденным» / «без скидки»: the steady discount of every fabric the search shows (a group: «peri», «tull»…). */
  const groupDiscount = async (d: number) => {
    const list = rows.filter((x) => x.active && (num(x.data.discount) ?? 0) !== d);
    if (!list.length) return;
    if (!(await (d ? askYes({ title: t("common.confirm.halfDiscount.title"), text: t("common.confirm.halfDiscount.text", { n: list.length, d: TULLE_HALF }), ok: t("common.confirm.halfDiscount.ok"), no: t("common.confirm.halfDiscount.no") }) : askYes({ title: t("common.confirm.noDiscount.title"), text: t("common.confirm.noDiscount.text", { n: list.length }), ok: t("common.confirm.noDiscount.ok"), no: t("common.confirm.noDiscount.no") })))) return;
    try {
      const done = await Promise.all(list.map((x) => api<{ item: CatalogRow }>("/api/estimates/catalog", { method: "POST", body: { op: "update", id: x.id, data: { discount: d } } })));
      const byId = new Map(done.map((r) => [r.item.id, r.item]));
      setItems((xs) => xs.map((x) => byId.get(x.id) ?? x));
      toast.ok(t("estux.group.done", { n: done.length }));
    } catch (e) { toast.error(e); }
  };
  const saveRules = async (next: EstimateRules) => {
    setRules(next);
    try { setRules((await api<{ rules: EstimateRules }>("/api/estimates/catalog", { method: "POST", body: { op: "rules", rules: next } })).rules); toast.ok(t("estimates.prices.saved")); }
    catch (e) { toast.error(e); setRules(rules); }
  };
  const editRules = (fn: (r: EstimateRules) => void) => { const n = structuredClone(rules); fn(n); void saveRules(n); };
  /** Rate prices that live as catalog rows (work:*, hook, tape:default, montage:*, delivery:*): edited there, read by every estimate. */
  const rateRow = (code: string) => items.find((x) => x.code === code && x.active);
  const RatePrice = ({ code, label, v, on, cost }: { code: string; label: string; v: number; on: (v: number) => void; cost?: boolean }) => {
    const row = rateRow(code);
    if (!row) return <NumCell label={label} money disabled={ro} value={v} required={v} onChange={(x) => { if (x !== null && x !== v) on(x); }} />;
    const cur = cost ? row.cost : row.price;
    return <NumCell label={label} money disabled={ro} value={cur} onChange={(x) => { if (x !== cur) void patch(row.id, cost ? { cost: x } : { price: x }); }} />;
  };
  const workCode = (k: BlockKind) => (k === "tulle" ? "work:tulle" : k === "roman" ? "work:roman" : k === "other" ? "" : "work:dense");

  const kinds: Record<Tab, CatalogKind[]> = { fabric: ["fabric"], tape: ["tape"], service: SERVICE_KINDS, tkalns: ["tkalns"], roman: ["roman_mech"], rates: [], montage: [], delivery: [] };
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return items.filter((x) => kinds[tab].includes(x.kind) && (showRemoved || x.active)
      && (tab !== "fabric" || ((!supFilter || x.data.supplier === supFilter) && (!noSellOnly || noSellPrice(x))))
      && (!n || x.name.toLowerCase().includes(n) || arr(x.data.aliases).some((a) => a.toLowerCase().includes(n)) || String(x.data.section ?? "").toLowerCase().includes(n)));
  }, [items, tab, q, showRemoved, supFilter, noSellOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const TABS: [Tab, string][] = [["fabric", t("estimates.prices.tFabric")], ["tape", t("estimates.prices.tTape")], ["service", t("estimates.prices.tService")], ["tkalns", "Tkalns"], ["roman", t("estimates.prices.tRoman")],
    ["rates", t("estimates.prices.tRates")], ["montage", t("estimates.prices.tMontage")], ["delivery", t("estimates.prices.tDelivery")]];
  const noSellCount = useMemo(() => items.filter((x) => x.kind === "fabric" && x.active && noSellPrice(x)).length, [items]);
  const supLabel = (k: string) => supRules[k]?.label ?? k.charAt(0).toUpperCase() + k.slice(1);
  const catalogTab = ["fabric", "tape", "service", "tkalns", "roman"].includes(tab);
  const removeBtn = (x: CatalogRow) => ro ? null : x.active
    ? <button type="button" className="btn-quiet px-1" aria-label={t("estimates.ui.remove")} title={t("estimates.ui.remove")} onClick={async () => { if (await askYes({ title: t("common.confirm.priceRemove.title"), text: t("common.confirm.priceRemove.text", { name: x.name }), ok: t("common.confirm.priceRemove.ok"), no: t("common.confirm.priceRemove.no"), danger: true })) void patch(x.id, { active: false }); }}>✕</button>
    : <button type="button" className="btn-quiet px-1" onClick={() => void patch(x.id, { active: true })}>{t("estimates.prices.restore")}</button>;
  const Th = ({ children, r }: { children?: React.ReactNode; r?: boolean }) => <th className={clsx("px-2 py-1 font-semibold", r && "text-right")}>{children}</th>;

  return (
    <div className="space-y-3">
      {dialog}
      <div className="card border-ok/30 bg-ok/5 p-3 text-small">{t("estimates.prices.historyNote")}</div>
      <div className="flex flex-wrap gap-1.5">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setTab(k); setAdding(null); }}
            className={clsx("chip-btn rounded-full border px-3 py-1 text-small", tab === k ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>{label}</button>
        ))}
      </div>
      {!ro && !catalogTab && <div><PriceImport items={items} canCost={canCost} onItems={setItems} /></div>}
      {catalogTab && (
        <div className="flex flex-wrap items-center gap-3">
          <input type="search" className="input max-w-sm" placeholder={t("estimates.prices.search")} aria-label={t("estimates.prices.search")} value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="flex items-center gap-1.5 text-small"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />{t("estimates.prices.showRemoved")}</label>
          {!ro && tab !== "roman" && <button type="button" className="btn-ghost" onClick={() => ask(tab === "service" ? "service" : (tab as CatalogKind), tab === "fabric" ? { data: { blockKind: "curtain" } } : {})}>+ {t("estimates.prices.add")}</button>}
          {!ro && <PriceImport items={items} canCost={canCost} onItems={setItems} />}
          <span className="text-micro text-muted">{t("estimates.prices.count", { n: rows.length })}</span>
          {tab === "fabric" && !narrow && <button type="button" className="btn-quiet" aria-pressed={allCols} onClick={() => setAllCols(!allCols)} data-all-cols="">{allCols ? t("estsup.col.fewer") : t("estsup.col.all")}</button>}
          {!ro && tab === "fabric" && q.trim() && rows.length > 0 && (
            <span className="inline-flex flex-wrap items-center gap-1.5" data-group-discount="">
              <button type="button" className="btn-quiet" onClick={() => void groupDiscount(TULLE_HALF)}>{t("estux.group.half", { d: TULLE_HALF, n: rows.length })}</button>
              <button type="button" className="btn-quiet" onClick={() => void groupDiscount(0)}>{t("estux.group.none")}</button>
            </span>
          )}
        </div>
      )}
      {!ro && adding && (
        <form className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white p-3" data-new-item="" onSubmit={(e) => { e.preventDefault(); void create(adding.kind, adding.extra); }}>
          <input autoFocus className="input max-w-sm" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label={t("estuxe.newItem.label")} placeholder={t("estuxe.newItem.placeholder")}
            onKeyDown={(e) => { if (e.key === "Escape") setAdding(null); }} />
          <span className="text-small text-muted">{adding.kind === "fabric" ? "" : SERVICE_LABEL(adding.kind)}</span>
          <button type="submit" className="btn-primary min-h-10" disabled={!newName.trim()}>{t("estuxe.newItem.create")}</button>
          <button type="button" className="btn-ghost min-h-10" onClick={() => setAdding(null)}>{t("estuxe.newItem.cancel")}</button>
        </form>
      )}


      {tab === "fabric" && <SupplierPanel items={items} rules={supRules} canWrite={canWrite && canCost} onRules={setSupRules} onItems={() => void reloadItems()} active={supFilter} onPick={setSupFilter} />}
      {tab === "fabric" && (supFilter || noSellCount > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-small" data-table-filters="">
          {supFilter && <button type="button" className="chip-btn rounded-full border border-ink bg-ink px-3 py-1 text-white" onClick={() => setSupFilter(null)} aria-label={t("estsup.chip.remove")} data-chip-supplier="">{supLabel(supFilter)} ×</button>}
          {(noSellCount > 0 || noSellOnly) && <button type="button" aria-pressed={noSellOnly} onClick={() => setNoSellOnly((v) => !v)} data-chip-nosell=""
            className={clsx("chip-btn rounded-full border px-3 py-1", noSellOnly ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>{t("estsup.chip.noSell", { n: noSellCount })}</button>}
        </div>
      )}
      {tab === "fabric" && narrow && (
        <div className="space-y-2" data-fabric-cards="">
          {rows.map((x) => (
            <div key={x.id} className={clsx("card space-y-2 p-3", !x.active && "opacity-50")} data-fabric-card="">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1"><TextCell label={t("estimates.prices.name")} disabled={ro} value={x.name} onChange={(v) => void patch(x.id, { name: v })} /></div>
                {removeBtn(x)}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-micro">
                <span className="rounded-full border border-line px-2 py-0.5 text-muted" data-supplier-chip="">{typeof x.data.supplier === "string" ? supLabel(x.data.supplier) : t("estsup.card.noSupplier")}</span>
                {x.data.discontinued === true && <Pill>{t("estsup.discontinued")}</Pill>}{x.data.priceCheck === true && <Pill>{t("estsup.check")}</Pill>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><span className="label">{t("estsup.col.sell")}</span>
                  <span className="flex items-center gap-1"><NumCell label={t("estsup.col.sell")} money disabled={ro} value={x.price} onChange={(v) => void patch(x.id, { price: v })} />{!ro && <PriceFx x={x} rules={supRules} canCost={canCost} onItem={putItem} />}</span>
                  <span className="text-micro text-muted">{t("estsup.col.sellSub")}</span><ChangedMark x={x} rules={supRules} ro={ro} onItem={putItem} /></div>
                {canCost && <div><span className="label">{t("estimates.prices.purchase")}</span><NumCell label={t("estimates.prices.purchase")} money disabled={ro} value={x.cost} onChange={(v) => void patch(x.id, { cost: v })} /></div>}
              </div>
            </div>
          ))}
        </div>
      )}
      {tab === "fabric" && !narrow && (
        <div className="card overflow-x-auto">
          <table className={clsx("w-full text-small", allCols ? "min-w-[1200px]" : "min-w-[640px]")} data-fabric-table={allCols ? "all" : "short"}>
            <thead><tr className="text-left text-micro text-muted"><Th>{t("estimates.prices.name")}</Th><Th>{t("estsup.col.supplier")}</Th>{allCols && <><Th>{t("estimates.prices.aliases")}</Th><Th>{t("estimates.prices.kind")}</Th></>}
              <th className="px-2 py-1 text-right font-semibold" title={t("estsup.col.sellHint")}>{t("estsup.col.sell")}<span className="block text-micro font-normal">{t("estsup.col.sellSub")}</span></th>
              {canCost && <Th r>{t("estimates.prices.purchase")}</Th>}<Th r>{t("estimates.prices.steadyDiscount")}</Th>
              {allCols && <><Th r>{t("estsup.col.roll")}</Th><Th r>{t("estsup.col.cut")}</Th><Th r>{t("estimates.prices.rollWidth")}</Th><Th r>{t("estimates.prices.rollHeight")}</Th><Th r>{t("estimates.prices.ratio")}</Th><Th>{t("estux.pattern.col")}</Th></>}<Th /></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id} className={clsx("border-t border-line", !x.active && "opacity-50")}>
                  <td className="w-48 px-2 py-1"><TextCell label={t("estimates.prices.name")} disabled={ro} value={x.name} onChange={(v) => void patch(x.id, { name: v })} />{x.data.discontinued === true && <Pill>{t("estsup.discontinued")}</Pill>}{x.data.priceCheck === true && <Pill>{t("estsup.check")}</Pill>}</td>
                  <td className="w-28 px-2 text-muted" data-col="supplier">{typeof x.data.supplier === "string" ? supLabel(x.data.supplier) : "—"}</td>
                  {allCols && <>
                    <td className="px-2"><TextCell label={t("estimates.prices.aliases")} disabled={ro} value={arr(x.data.aliases).join(", ")} onChange={(v) => void patch(x.id, { data: { aliases: v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40) } })} /></td>
                    <td className="w-32 px-2">
                      <select aria-label={t("estimates.prices.kind")} className="w-full rounded-md border border-field-line bg-white px-1 py-1 text-small" disabled={ro} value={String(x.data.blockKind ?? "curtain")} onChange={(e) => void patch(x.id, { data: { blockKind: e.target.value } })}>
                        {BLOCK_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL(k)}</option>)}
                      </select>
                    </td></>}
                  <td className="w-28 px-2"><span className="flex items-center gap-1"><NumCell label={t("estsup.col.sell")} money disabled={ro} value={x.price} onChange={(v) => void patch(x.id, { price: v })} />{!ro && <PriceFx x={x} rules={supRules} canCost={canCost} onItem={putItem} />}</span><ChangedMark x={x} rules={supRules} ro={ro} onItem={putItem} /></td>
                  {canCost && <td className="w-24 px-2"><NumCell label={t("estimates.prices.purchase")} money disabled={ro} value={x.cost} onChange={(v) => void patch(x.id, { cost: v })} /></td>}
                  <td className="w-20 px-2"><NumCell label={t("estimates.prices.steadyDiscount")} disabled={ro} value={num(x.data.discount) || null} auto={0} max={100} onChange={(v) => void patch(x.id, { data: { discount: v ?? 0 } })} /></td>
                  {allCols && <>
                    <RollCutCells x={x} canCost={canCost} ro={ro} onItem={putItem} />
                    <td className="w-20 px-2"><NumCell label={t("estimates.prices.rollWidth")} disabled={ro} value={num(x.data.rollWidth)} max={10} onChange={(v) => void patch(x.id, { data: { rollWidth: v } })} /></td>
                    <td className="w-20 px-2"><NumCell label={t("estimates.prices.rollHeight")} disabled={ro} value={num(x.data.rollHeight)} max={10} onChange={(v) => void patch(x.id, { data: { rollHeight: v } })} /></td>
                    <td className="w-20 px-2"><NumCell label={t("estimates.prices.ratio")} disabled={ro} value={num(x.data.fold)} max={6} onChange={(v) => void patch(x.id, { data: { fold: v } })} /></td>
                    <td className="w-24 px-2"><label className="inline-flex items-center gap-1.5 whitespace-nowrap text-micro text-ink-2" title={t("estux.pattern.colHint")}>
                      <input type="checkbox" aria-label={`${t("estux.pattern.col")}: ${x.name}`} disabled={ro} checked={patternedOf(x)} onChange={(e) => void patch(x.id, { data: { patterned: e.target.checked } })} />+0,50</label></td></>}
                  <td className="w-16 px-2 text-center">{removeBtn(x)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(tab === "tape" || tab === "service") && (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[800px] text-small">
            <thead><tr className="text-left text-micro text-muted">{tab === "service" && <Th>{t("estimates.prices.group")}</Th>}<Th>{t("estimates.prices.name")}</Th><Th>{t("estimates.prices.aliases")}</Th><Th>{t("estimates.ui.unit")}</Th><Th r>{t("estimates.prices.sell")}</Th>{canCost && <Th r>{t("estimates.prices.purchase")}</Th>}<Th /></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id} className={clsx("border-t border-line", !x.active && "opacity-50")}>
                  {tab === "service" && <td className="w-32 px-2 py-1 text-muted">{SERVICE_LABEL(x.kind)}</td>}
                  <td className="w-56 px-2 py-1"><TextCell label={t("estimates.prices.name")} disabled={ro} value={x.name} onChange={(v) => void patch(x.id, { name: v })} /></td>
                  <td className="px-2"><TextCell label={t("estimates.prices.aliases")} disabled={ro} value={arr(x.data.aliases).join(", ")} onChange={(v) => void patch(x.id, { data: { aliases: v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40) } })} /></td>
                  <td className="w-20 px-2"><TextCell label={t("estimates.ui.unit")} disabled={ro} value={x.unit} onChange={(v) => void patch(x.id, { unit: v })} /></td>
                  <td className="w-28 px-2"><span className="flex items-center gap-1"><NumCell label={t("estimates.prices.sell")} money disabled={ro} value={x.price} onChange={(v) => void patch(x.id, { price: v })} />{!ro && <PriceFx x={x} rules={supRules} canCost={canCost} onItem={putItem} />}</span><ChangedMark x={x} rules={supRules} ro={ro} onItem={putItem} /></td>
                  {canCost && <td className="w-24 px-2"><NumCell label={t("estimates.prices.purchase")} money disabled={ro} value={x.cost} onChange={(v) => void patch(x.id, { cost: v })} /></td>}
                  <td className="w-16 px-2 text-center">{removeBtn(x)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!ro && tab === "service" && (
            <div className="flex flex-wrap gap-1.5 border-t border-line p-2">
              {SERVICE_KINDS.map((k) => <button key={k} type="button" className="btn-quiet" onClick={() => ask(k)}>+ {SERVICE_LABEL(k)}</button>)}
            </div>
          )}
        </div>
      )}

      {tab === "tkalns" && (
        <div className="card overflow-x-auto">
          <p className="px-3 pt-2 text-micro text-muted">{t("estimates.prices.tkalnsNote", { k: String(rules.tkalnsMarkup).replace(".", ",") })}</p>
          <table className="w-full min-w-[900px] text-small">
            <thead><tr className="text-left text-micro text-muted"><Th>{t("estimates.prices.section")}</Th><Th>{t("estimates.prices.name")}</Th><Th>{t("estimates.prices.variant")}</Th><Th>{t("estimates.ui.unit")}</Th>{canCost && <Th r>{t("estimates.prices.purchaseExVat")}</Th>}{canCost && <Th r>× {String(rules.tkalnsMarkup).replace(".", ",")}</Th>}<Th r>{t("estimates.prices.sell")}</Th><Th /></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id} className={clsx("border-t border-line", !x.active && "opacity-50")}>
                  <td className="max-w-[220px] truncate px-2 py-1 text-muted" title={String(x.data.section ?? "")}>{String(x.data.section ?? "")}</td>
                  <td className="px-2"><TextCell label={t("estimates.prices.name")} disabled={ro} value={x.name} onChange={(v) => void patch(x.id, { name: v })} /></td>
                  <td className="w-32 px-2 text-muted">{String(x.data.variant ?? "")}{x.data.uncertain ? <span title={String(x.data.uncertain)}> ⚠</span> : null}</td>
                  <td className="w-14 px-2">{x.unit}</td>
                  {canCost && <td className="w-24 px-2"><NumCell label={t("estimates.prices.purchaseExVat")} money disabled={ro} value={x.cost} onChange={(v) => void patch(x.id, { cost: v })} /></td>}
                  {canCost && <td className="w-24 px-2 text-right tabular-nums text-muted">{x.cost !== null ? eur(Math.round(x.cost * rules.tkalnsMarkup)) : "—"}</td>}
                  <td className="w-24 px-2"><NumCell label={t("estimates.prices.sell")} money disabled={ro} value={x.price} onChange={(v) => void patch(x.id, { price: v })} /></td>
                  <td className="w-16 px-2 text-center">{removeBtn(x)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "roman" && rows.map((m) => <RomanMatrix key={m.id} m={m} markup={rules.tkalnsMarkup} canCost={canCost} />)}

      {tab === "rates" && (
        <div className="space-y-3">
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[760px] text-small">
              <thead><tr className="text-left text-micro text-muted"><Th>{t("estimates.prices.kind")}</Th><Th r>{t("estimates.prices.ratio")}</Th><Th r>{t("estimates.prices.allowance")}</Th><Th r>{t("estimates.prices.workHeight")}</Th><Th r>{t("estimates.prices.workMeters")}</Th><Th r>{t("estimates.prices.workPrice")}</Th>{canCost && <Th r>{t("estimates.prices.workCost")}</Th>}</tr></thead>
              <tbody>
                {BLOCK_KINDS.map((k) => {
                  const r = rules.kinds[k];
                  return (
                    <tr key={k} className="border-t border-line">
                      <td className="px-2 py-1">{KIND_LABEL(k)}</td>
                      <td className="w-20 px-2"><NumCell label={t("estimates.prices.ratio")} disabled={ro} value={r.fold} required={r.fold} min={0.5} max={6} onChange={(v) => editRules((x) => { x.kinds[k].fold = v ?? r.fold; })} /></td>
                      <td className="w-20 px-2"><NumCell label={t("estimates.prices.allowance")} disabled={ro} value={k === "roman" ? r.romanAdd ?? 0 : r.allowance} required={0} max={5} onChange={(v) => editRules((x) => { if (k === "roman") x.kinds[k].romanAdd = v ?? 0; else x.kinds[k].allowance = v ?? 0; })} /></td>
                      <td className="w-20 px-2"><NumCell label={t("estimates.prices.workHeight")} disabled={ro || k === "roman"} value={r.workHeight} required={0} max={20} onChange={(v) => editRules((x) => { x.kinds[k].workHeight = v ?? 0; })} /></td>
                      <td className="w-20 px-2"><NumCell label={t("estimates.prices.workMeters")} disabled={ro || k === "roman"} value={r.workMeters} required={0} max={20} onChange={(v) => editRules((x) => { x.kinds[k].workMeters = v ?? 0; })} /></td>
                      <td className="w-24 px-2"><RatePrice code={workCode(k)} label={t("estimates.prices.workPrice")} v={r.workPrice} on={(v) => editRules((x) => { x.kinds[k].workPrice = v; })} /></td>
                      {canCost && <td className="w-24 px-2"><NumCell label={t("estimates.prices.workCost")} money disabled={ro} value={r.workCost} onChange={(v) => { if (v !== r.workCost) editRules((x) => { x.kinds[k].workCost = v; }); }} /></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="px-3 pb-2 text-micro text-muted">{t("estimates.prices.ratesNote")}</p>
          </div>
          <div className="card grid gap-3 p-4 text-small sm:grid-cols-3">
            <RuleNum label={t("estimates.prices.tapeExtra")} v={rules.tapeExtra} ro={ro} on={(v) => editRules((x) => { x.tapeExtra = v; })} />
            <RuleNum label={t("estimates.prices.fabricRound")} v={rules.fabricRound} ro={ro} on={(v) => editRules((x) => { x.fabricRound = v; })} />
            <label className="block"><span className="label">{t("estimates.prices.tapeName")}</span><TextCell label={t("estimates.prices.tapeName")} disabled={ro} value={rules.tapeName} onChange={(v) => editRules((x) => { x.tapeName = v || x.tapeName; })} /></label>
            <label className="block"><span className="label">{t("estimates.prices.tapePrice")}</span><RatePrice code="tape:default" label={t("estimates.prices.tapePrice")} v={rules.tapePrice} on={(v) => editRules((x) => { x.tapePrice = v; })} /></label>
            {canCost && <label className="block"><span className="label">{t("estimates.prices.tapeCost")}</span><NumCell label={t("estimates.prices.tapeCost")} money disabled={ro} value={rules.tapeCost} onChange={(v) => { if (v !== rules.tapeCost) editRules((x) => { x.tapeCost = v; }); }} /></label>}
            <RuleNum label={t("estimates.prices.hooksPerMeter")} v={rules.hooksPerMeter} ro={ro} on={(v) => editRules((x) => { x.hooksPerMeter = v; })} />
            <label className="block"><span className="label">{t("estimates.prices.hookPrice")}</span><RatePrice code="hook" label={t("estimates.prices.hookPrice")} v={rules.hookPrice} on={(v) => editRules((x) => { x.hookPrice = v; })} /></label>
            {canCost && <label className="block"><span className="label">{t("estimates.prices.hookCost")}</span><RatePrice code="hook" cost label={t("estimates.prices.hookCost")} v={rules.hookCost} on={(v) => editRules((x) => { x.hookCost = v; })} /></label>}
            <label className="block"><span className="label">{t("estimates.prices.hooksRound")}</span>
              <select className="input py-1" disabled={ro} value={rules.hooksRound} onChange={(e) => editRules((x) => { x.hooksRound = e.target.value as "none" | "ceil"; })}>
                <option value="none">{t("estimates.prices.hooksAsIs")}</option><option value="ceil">{t("estimates.prices.hooksCeil")}</option>
              </select>
            </label>
            <RuleNum label={t("estimates.prices.tkalnsMarkup")} v={rules.tkalnsMarkup} ro={ro} on={(v) => editRules((x) => { x.tkalnsMarkup = v; })} />
          </div>
        </div>
      )}

      {tab === "montage" && (
        <div className="card grid gap-3 p-4 text-small sm:grid-cols-2">
          <label className="block"><span className="label">{t("estimates.prices.mPerMeter")}</span><RatePrice code="montage:rail_m" label={t("estimates.prices.mPerMeter")} v={rules.montage.perMeter} on={(v) => editRules((x) => { x.montage.perMeter = v; })} /></label>
          <RuleNum label={t("estimates.prices.mBase")} v={rules.montage.base} money ro={ro} on={(v) => editRules((x) => { x.montage.base = v; })} />
          <label className="block"><span className="label">{t("estimates.prices.mBlinds")}</span><RatePrice code="montage:blind" label={t("estimates.prices.mBlinds")} v={rules.montage.blinds} on={(v) => editRules((x) => { x.montage.blinds = v; })} /></label>
          <label className="block"><span className="label">{t("estimates.prices.mBlindsMin")}</span><RatePrice code="montage:blind_min" label={t("estimates.prices.mBlindsMin")} v={rules.montage.blindsMin} on={(v) => editRules((x) => { x.montage.blindsMin = v; })} /></label>
        </div>
      )}

      {tab === "delivery" && (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[720px] text-small">
            <thead><tr className="text-left text-micro text-muted"><Th>{t("estimates.prices.zone")}</Th><Th>{t("estimates.prices.places")}</Th><Th r>{t("estimates.prices.price")}</Th><Th /></tr></thead>
            <tbody>
              {rules.delivery.map((z, i) => (
                <tr key={z.key} className="border-t border-line">
                  <td className="w-64 px-2 py-1"><TextCell label={t("estimates.prices.zone")} disabled={ro} value={z.label} onChange={(v) => editRules((x) => { x.delivery[i].label = v || z.label; })} /></td>
                  <td className="px-2"><TextCell label={t("estimates.prices.places")} disabled={ro} value={z.places.join(", ")} onChange={(v) => editRules((x) => { x.delivery[i].places = v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 80); })} /></td>
                  <td className="w-28 px-2">{rateRow(`delivery:${z.key}`) ? <RatePrice code={`delivery:${z.key}`} label={t("estimates.prices.price")} v={z.price ?? 0} on={() => undefined} /> : <NumCell label={t("estimates.prices.price")} money disabled={ro} value={z.price} onChange={(v) => editRules((x) => { x.delivery[i].price = v; })} />}</td>
                  <td className="w-12 px-2 text-center">{!ro && rules.delivery.length > 1 && <button type="button" className="btn-quiet px-1" aria-label={t("estimates.ui.remove")} onClick={async () => { if (await askYes({ title: t("common.confirm.priceRemove.title"), text: t("common.confirm.priceRemove.text", { name: z.label }), ok: t("common.confirm.priceRemove.ok"), no: t("common.confirm.priceRemove.no"), danger: true })) editRules((x) => { x.delivery.splice(i, 1); }); }}>✕</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-3 pb-2 pt-1 text-micro text-muted">{t("estimates.prices.deliveryNote")}</p>
          {!ro && <div className="border-t border-line p-2"><button type="button" className="btn-quiet" onClick={() => editRules((x) => { x.delivery.push({ key: `z${Date.now().toString(36)}`, label: t("estimates.prices.newZone"), price: null, places: [] }); })}>+ {t("estimates.prices.addZone")}</button></div>}
        </div>
      )}
    </div>
  );
}

function RuleNum({ label, v, on, ro, money }: { label: string; v: number; on: (v: number) => void; ro: boolean; money?: boolean }) {
  return <label className="block"><span className="label">{label}</span><NumCell label={label} money={money} disabled={ro} value={v} required={v} onChange={(x) => { if (x !== null && x !== v) on(x); }} /></label>;
}

type Cell = { height: string | null; width: number | null; ribs: number | null; cost: number | null; sell: number | null };
function RomanMatrix({ m, markup, canCost }: { m: CatalogRow; markup: number; canCost: boolean }) {
  const cells = (Array.isArray(m.data.cells) ? m.data.cells : []) as Cell[];
  const widths = [...new Set(cells.map((c) => c.width).filter((w): w is number => w !== null))].sort((a, b) => a - b);
  const heights = [...new Set(cells.map((c) => c.height ?? ""))];
  const at = (h: string, w: number) => cells.find((c) => (c.height ?? "") === h && c.width === w);
  return (
    <div className="card overflow-x-auto p-3">
      <div className="flex flex-wrap items-center gap-2"><b>{m.name}</b><Pill tone="neutral">{String(m.data.section ?? "")}</Pill></div>
      <p className="mt-1 text-micro text-muted">{t("estimates.prices.romanNote", { k: String(markup).replace(".", ",") })}</p>
      <table className="mt-2 text-micro tabular-nums">
        <thead><tr><th className="px-1.5 py-1 text-left">{t("estimates.prices.heightWidth")}</th>{widths.map((w) => <th key={w} className="px-1.5 text-right">{w}</th>)}</tr></thead>
        <tbody>
          {heights.map((h) => (
            <tr key={h} className="border-t border-line">
              <td className="whitespace-nowrap px-1.5 py-1 text-muted">{h}</td>
              {widths.map((w) => {
                const c = at(h, w);
                const sell = c?.sell ?? null;
                return <td key={w} className="px-1.5 text-right" title={canCost && c?.cost != null ? `${t("estimates.prices.purchaseExVat")}: ${eur(c.cost)}` : undefined}>{sell !== null ? String(sell / 100) : "—"}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
