"use client";
/**
 * «Формулы расчёта» (inside «Прайс для смет»): every rule the smart fill counts with, as a readable formula with its current
 * numbers in place. Numbers of the formulas (allowances, ratios, passes, roll widths, thresholds, hooks per metre, roman step,
 * brackets per metre, places of the delivery zones) live in `rules.smart` (validated by SmartRules on save); prices (sewing
 * rates, hooks, montage, delivery, profiles) are catalog rows and save at once. A live «пример» runs the same suggestLines with
 * the numbers on the screen. Saved changes apply to new estimates only (estimates keep their snapshot).
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { CatalogRow } from "@/lib/estimates/service";
import type { EstimateRules } from "@/lib/estimates/types";
import { DEFAULT_SMART_RULES, SmartRules, smartRulesOf, suggestLines, type SmartFamily } from "@/lib/estimates/smart";
import { NumCell, TextCell } from "./fields";
import { t } from "@/i18n";

type Role = "tulle" | "curtain" | "blackout" | "velvet";
const ROLES: Role[] = ["tulle", "curtain", "blackout", "velvet"];
const ROLE_LABEL = (r: Role) => ({ tulle: t("estimates.ui.kindTulle"), curtain: t("estimates.ui.kindCurtain"), blackout: t("estimates.ui.kindBlackout"), velvet: t("estimates.formulas.velvet") })[r];
const eur = (c: number | null | undefined) => (c === null || c === undefined ? "—" : fmtMoney(c, { decimals: "always" }));
const n = (x: number | undefined) => (x === undefined ? "—" : String(x).replace(".", ","));

/** A small inline number inside a formula. */
function Num({ v, on, ro, label, max = 100, step }: { v: number | undefined; on: (v: number | undefined) => void; ro: boolean; label: string; max?: number; step?: string }) {
  return (
    <span className="mx-0.5 inline-block w-16 align-middle" title={step}>
      <NumCell label={label} disabled={ro} value={v ?? null} max={max} onChange={(x) => on(x ?? undefined)} />
    </span>
  );
}

export function FormulaScreen({ items, rules, canWrite, onRules, patchItem }: {
  items: CatalogRow[]; rules: EstimateRules; canWrite: boolean;
  onRules: (r: EstimateRules) => void;
  patchItem: (id: string, p: Record<string, unknown>) => Promise<void>;
}) {
  const toast = useToast();
  const ro = !canWrite;
  const saved = useMemo(() => smartRulesOf(rules.smart), [rules.smart]);
  const [draft, setDraft] = useState<SmartRules>(saved);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const edit = (fn: (d: SmartRules) => void) => setDraft((d) => { const x = structuredClone(d); fn(x); return x; });
  const valid = SmartRules.safeParse(draft);

  const rate = (code: string) => items.find((x) => x.code === code && x.active);
  const Price = ({ code, label }: { code: string; label: string }) => {
    const row = rate(code);
    if (!row) return <b>—</b>;
    return <span className="mx-0.5 inline-block w-20 align-middle"><NumCell label={label} money disabled={ro} value={row.price} onChange={(x) => { if (x !== row.price) void patchItem(row.id, { price: x }); }} /></span>;
  };

  const save = async () => {
    if (!valid.success) { toast.error(new Error(t("estimates.formulas.invalid", { path: valid.error.issues[0]?.path.join(".") ?? "" }))); return; }
    setSaving(true);
    // the simple calculator of hand-typed rows follows the same numbers (allowance, tape, hooks, ratio, passes)
    const next: EstimateRules = structuredClone(rules);
    next.smart = valid.data;
    next.kinds.tulle.allowance = valid.data.allowance.light;
    next.kinds.curtain.allowance = valid.data.allowance.dense;
    next.kinds.blackout.allowance = valid.data.allowance.dense;
    next.tapeExtra = valid.data.tapeExtraPerPiece;
    next.hooksPerMeter = valid.data.hooksPerM;
    next.kinds.tulle.fold = valid.data.roleRatio.tulle;
    next.kinds.curtain.fold = valid.data.roleRatio.curtain;
    next.kinds.blackout.fold = valid.data.roleRatio.blackout;
    next.kinds.tulle.workMeters = valid.data.rolePasses.tulle;
    next.kinds.curtain.workMeters = valid.data.rolePasses.curtain;
    next.kinds.blackout.workMeters = valid.data.rolePasses.blackout;
    try {
      const r = await api<{ rules: EstimateRules }>("/api/estimates/catalog", { method: "POST", body: { op: "rules", rules: next } });
      onRules(r.rules);
      setDraft(smartRulesOf(r.rules.smart));
      toast.ok(t("estimates.formulas.saved"));
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };

  // ---------------------------------------------------------------- live example with the numbers on the screen
  const [ex, setEx] = useState({ w: 2.4, h: 2.6, fabric: "Yildiz 102", dense: "Blek 24", cornice: true, roman: false });
  const example = useMemo(() => {
    const items0 = ex.roman
      ? [{ type: "roman" as const, fabric: ex.fabric }]
      : [{ type: "curtain" as const, fabric: ex.fabric }, ...(ex.dense.trim() ? [{ type: "curtain" as const, fabric: ex.dense }] : [])];
    const pos = { title: t("estimates.formulas.example"), openings: [{ width: ex.w, height: ex.h }], items: [...items0, ...(ex.cornice && !ex.roman ? [{ type: "cornice" as const, profile: "KS balts" }] : [])] };
    try {
      const cat = items.filter((x) => x.active);
      return suggestLines({ positions: [pos], delivery: { zone: "riga" } }, cat, { ...rules, smart: valid.success ? valid.data : saved });
    } catch { return null; }
  }, [ex, items, rules, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  const fam = (i: number, fn: (f: SmartFamily) => void) => edit((d) => fn(d.families[i]));
  const Sec = ({ title, formula, children }: { title: string; formula: React.ReactNode; children?: React.ReactNode }) => (
    <section className="card p-4">
      <h3 className="text-h">{title}</h3>
      <div className="mt-2 flex flex-wrap items-center gap-y-1 rounded-lg bg-stone/60 px-3 py-2 text-body">{formula}</div>
      {children && <div className="mt-2 text-small text-muted">{children}</div>}
    </section>
  );

  return (
    <div className="space-y-3">
      <div className="card flex flex-wrap items-center gap-2 border-ok/30 bg-ok/5 p-3 text-small">
        <span className="flex-1">{t("estimates.formulas.note")}</span>
        {!ro && <button type="button" className="btn-quiet" onClick={() => setDraft(DEFAULT_SMART_RULES)}>{t("estimates.formulas.reset")}</button>}
        {!ro && <button type="button" className="btn-primary" disabled={!dirty || saving || !valid.success} onClick={() => void save()}>{saving ? t("estimates.ui.saving") : t("estimates.formulas.save")}</button>}
      </div>
      {!valid.success && <div role="alert" className="card border-bad/40 bg-bad/5 p-3 text-small">{t("estimates.formulas.invalid", { path: valid.error.issues[0]?.path.join(".") ?? "" })}</div>}

      <Sec title={t("estimates.formulas.fabricWidth")} formula={<>
        {t("estimates.formulas.fabricWidthF")} ⌈ W × k + <Num ro={ro} label={t("estimates.formulas.allowLight")} v={draft.allowance.light} max={5} on={(v) => edit((d) => { d.allowance.light = v ?? 0; })} /> {t("estimates.formulas.tulleShort")} / <Num ro={ro} label={t("estimates.formulas.allowDense")} v={draft.allowance.dense} max={5} on={(v) => edit((d) => { d.allowance.dense = v ?? 0; })} /> {t("estimates.formulas.denseShort")} ⌉ {t("estimates.formulas.to01")}
      </>}>{t("estimates.formulas.fabricWidthHint")}</Sec>

      <Sec title={t("estimates.formulas.fabricDrops")} formula={<>
        {t("estimates.formulas.fabricDropsF")} (H + <Num ro={ro} label={t("estimates.formulas.dropAllowance")} v={draft.dropAllowance} max={5} on={(v) => edit((d) => { d.dropAllowance = v ?? 0; })} />) × n; n = ⌈W × k ÷ {t("estimates.formulas.rollWidth")} − <Num ro={ro} label={t("estimates.formulas.dropTolerance")} v={draft.dropTolerance} max={1} on={(v) => edit((d) => { d.dropTolerance = v ?? 0; })} />⌉
      </>}>{t("estimates.formulas.fabricDropsHint")}</Sec>

      <section className="card overflow-x-auto p-4">
        <h3 className="text-h">{t("estimates.formulas.families")}</h3>
        <p className="mt-1 text-small text-muted">{t("estimates.formulas.familiesHint")}</p>
        <table className="mt-2 w-full min-w-[980px] text-small">
          <thead><tr className="text-left text-micro text-muted">
            <th className="py-1 pr-2">{t("estimates.formulas.fKey")}</th><th className="pr-2">{t("estimates.formulas.fPattern")}</th><th className="pr-2">{t("estimates.prices.kind")}</th>
            <th className="pr-2 text-right">{t("estimates.formulas.fMaxH")}</th><th className="pr-2 text-right">{t("estimates.formulas.rollWidth")}</th><th className="pr-2 text-right">k</th>
            <th className="pr-2 text-right">{t("estimates.formulas.fAllowance")}</th><th className="pr-2 text-right">{t("estimates.formulas.fDropAllowance")}</th><th className="pr-2 text-right">{t("estimates.formulas.fPasses")}</th>
            <th className="pr-2">{t("estimates.formulas.fTape")}</th><th className="pr-2">{t("estimates.formulas.fWork")}</th><th />
          </tr></thead>
          <tbody>
            {draft.families.map((f, i) => (
              <tr key={i} className="border-t border-line">
                <td className="w-24 py-1 pr-2"><TextCell label={t("estimates.formulas.fKey")} disabled={ro} value={f.key} onChange={(v) => fam(i, (x) => { x.key = v || x.key; })} /></td>
                <td className="w-40 pr-2"><TextCell label={t("estimates.formulas.fPattern")} disabled={ro} value={f.pattern} onChange={(v) => fam(i, (x) => { x.pattern = v || x.pattern; })} /></td>
                <td className="w-28 pr-2">
                  <select aria-label={t("estimates.prices.kind")} className="w-full rounded-md border border-field-line bg-white px-1 py-1 text-small" disabled={ro} value={f.role} onChange={(e) => fam(i, (x) => { x.role = e.target.value as Role; })}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL(r)}</option>)}
                  </select>
                </td>
                <td className="w-16 pr-2"><NumCell label={t("estimates.formulas.fMaxH")} disabled={ro} value={f.maxH ?? null} max={20} onChange={(v) => fam(i, (x) => { x.maxH = v ?? undefined; })} /></td>
                <td className="w-16 pr-2"><NumCell label={t("estimates.formulas.rollWidth")} disabled={ro} value={f.dropWidth} required={f.dropWidth} max={20} onChange={(v) => fam(i, (x) => { x.dropWidth = v ?? x.dropWidth; })} /></td>
                <td className="w-14 pr-2"><NumCell label="k" disabled={ro} value={f.ratio ?? null} max={4} onChange={(v) => fam(i, (x) => { x.ratio = v ?? undefined; })} /></td>
                <td className="w-16 pr-2"><NumCell label={t("estimates.formulas.fAllowance")} disabled={ro} value={f.allowance ?? null} max={20} onChange={(v) => fam(i, (x) => { x.allowance = v ?? undefined; })} /></td>
                <td className="w-16 pr-2"><NumCell label={t("estimates.formulas.fDropAllowance")} disabled={ro} value={f.dropAllowance ?? null} max={20} onChange={(v) => fam(i, (x) => { x.dropAllowance = v ?? undefined; })} /></td>
                <td className="w-14 pr-2"><NumCell label={t("estimates.formulas.fPasses")} disabled={ro} value={f.passes ?? null} max={12} onChange={(v) => fam(i, (x) => { x.passes = v === null ? undefined : Math.round(v); })} /></td>
                <td className="w-24 pr-2"><TextCell label={t("estimates.formulas.fTape")} disabled={ro} value={f.tapeLabel ?? ""} onChange={(v) => fam(i, (x) => { x.tapeLabel = v || undefined; })} /></td>
                <td className="w-20 pr-2"><TextCell label={t("estimates.formulas.fWork")} disabled={ro} value={f.workKey ?? ""} onChange={(v) => fam(i, (x) => { x.workKey = v || undefined; })} /></td>
                <td className="w-8 text-center">{!ro && <button type="button" className="btn-quiet px-1" aria-label={t("estimates.ui.remove")} onClick={() => edit((d) => { d.families.splice(i, 1); })}>✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!ro && <button type="button" className="btn-quiet mt-1" onClick={() => edit((d) => { d.families.push({ key: `new${d.families.length + 1}`, pattern: "^new", role: "curtain", maxH: 2.95, dropWidth: 2.8 }); })}>+ {t("estimates.formulas.addFamily")}</button>}
        <p className="mt-2 text-micro text-muted">{t("estimates.formulas.rolesHint")}</p>
        <table className="mt-1 text-small">
          <thead><tr className="text-left text-micro text-muted"><th className="py-1 pr-3">{t("estimates.prices.kind")}</th><th className="pr-3 text-right">k</th><th className="pr-3 text-right">{t("estimates.formulas.panels")}</th><th className="pr-3 text-right">{t("estimates.formulas.fPasses")}</th></tr></thead>
          <tbody>
            {ROLES.map((r) => (
              <tr key={r} className="border-t border-line">
                <td className="py-1 pr-3">{ROLE_LABEL(r)}</td>
                <td className="w-16 pr-3"><NumCell label="k" disabled={ro} value={draft.roleRatio[r]} required={draft.roleRatio[r]} max={4} onChange={(v) => edit((d) => { d.roleRatio[r] = v ?? d.roleRatio[r]; })} /></td>
                <td className="w-16 pr-3">
                  <select aria-label={t("estimates.formulas.panels")} className="rounded-md border border-field-line bg-white px-1 py-1 text-small" disabled={ro} value={draft.rolePanels[r]} onChange={(e) => edit((d) => { d.rolePanels[r] = e.target.value === "1" ? 1 : 2; })}>
                    <option value="1">1</option><option value="2">2</option>
                  </select>
                </td>
                <td className="w-16 pr-3"><NumCell label={t("estimates.formulas.fPasses")} disabled={ro} value={draft.rolePasses[r]} required={draft.rolePasses[r]} max={12} onChange={(v) => edit((d) => { d.rolePasses[r] = Math.max(1, Math.round(v ?? d.rolePasses[r])); })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <Sec title={t("estimates.formulas.tape")} formula={<>{t("estimates.formulas.tapeF")} + <Num ro={ro} label={t("estimates.formulas.tape")} v={draft.tapeExtraPerPiece} max={5} on={(v) => edit((d) => { d.tapeExtraPerPiece = v ?? 0; })} /> {t("estimates.formulas.perWindow")}</>}>{t("estimates.formulas.tapeHint")}</Sec>

      <Sec title={t("estimates.formulas.work")} formula={<>{t("estimates.formulas.workF")}</>}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t("estimates.ui.kindTulle")}<Price code="work:tulle" label="work:tulle" /></span>
          <span>Peri<Price code="work:peri" label="work:peri" /></span>
          <span>{t("estimates.formulas.dense")}<Price code="work:dense" label="work:dense" /></span>
          <span>Deko<Price code="work:deko" label="work:deko" /></span>
          <span>{t("estimates.formulas.velvet")}<Price code="work:velvet" label="work:velvet" /></span>
          <span>Draper<Price code="work:draper" label="work:draper" /></span>
          <span>Woal<Price code="work:woal" label="work:woal" /></span>
        </span>
        <span className="mt-1 block">{t("estimates.formulas.workHint")}</span>
      </Sec>

      <Sec title={t("estimates.formulas.hooks")} formula={<>{t("estimates.formulas.hooksF")} × <Num ro={ro} label={t("estimates.formulas.hooks")} v={draft.hooksPerM} on={(v) => edit((d) => { d.hooksPerM = v ?? 15; })} /> × <Price code="hook" label="hook" /></>} />

      <Sec title={t("estimates.formulas.roman")} formula={<>
        {t("estimates.formulas.romanF1")} ⌈W + <Num ro={ro} label={t("estimates.formulas.romanAllowance")} v={draft.roman.allowance} max={5} on={(v) => edit((d) => { d.roman.allowance = v ?? 0; })} />⌉ {t("estimates.formulas.romanStep")} <Num ro={ro} label={t("estimates.formulas.romanStep")} v={draft.roman.step} max={1} on={(v) => edit((d) => { d.roman.step = v && v >= 0.01 ? v : 0.05; })} /> м;
        &nbsp;{t("estimates.formulas.romanF2")} W × H × <Price code="work:roman" label="work:roman" />;
        &nbsp;{t("estimates.formulas.romanF3")} ⌈{t("estimates.formulas.matrix")} × {n(rules.tkalnsMarkup)}⌉
      </>}>{t("estimates.formulas.romanHint", { h: n(draft.roman.tallH) })} <Num ro={ro} label={t("estimates.formulas.tallH")} v={draft.roman.tallH} max={10} on={(v) => edit((d) => { d.roman.tallH = v ?? 2.5; })} /></Sec>

      <Sec title={t("estimates.formulas.rails")} formula={<>{t("estimates.formulas.railsF")}; {t("estimates.formulas.bracketsF")} × <Num ro={ro} label={t("estimates.formulas.bracketsPerM")} v={draft.bracketsPerM} max={10} on={(v) => edit((d) => { d.bracketsPerM = v ?? 2; })} /></>}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {["ks_white", "ks_black", "cabin", "u", "alex", "alex_gold", "crs20", "crs28"].map((k) => <span key={k}>{draft.profiles.find((p) => p.key === k)?.veids ?? k}<Price code={`rail:${k}`} label={`rail:${k}`} /></span>)}
        </span>
      </Sec>

      <Sec title={t("estimates.formulas.montage")} formula={<>{t("estimates.formulas.montageF1")} × <Price code="montage:rail_m" label="montage:rail_m" />; {t("estimates.formulas.montageF2")} × <Price code="montage:blind" label="montage:blind" /> ({t("estimates.formulas.min")} <Price code="montage:blind_min" label="montage:blind_min" />); {t("estimates.formulas.montageF3")} × <Price code="montage:existing_m" label="montage:existing_m" /></>} />

      <Sec title={t("estimates.formulas.delivery")} formula={<>{t("estimates.formulas.deliveryRiga")} <Price code="delivery:riga" label="delivery:riga" />; {t("estimates.formulas.deliveryNear")} <Price code="delivery:near" label="delivery:near" />; {t("estimates.formulas.deliveryOther")}</>}>
        <label className="mt-1 block">{t("estimates.formulas.placesNear")}<TextCell label={t("estimates.formulas.placesNear")} disabled={ro} value={draft.places.near.join(", ")} onChange={(v) => edit((d) => { d.places.near = v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 300); })} /></label>
        <label className="mt-1 block">{t("estimates.formulas.placesRiga")}<TextCell label={t("estimates.formulas.placesRiga")} disabled={ro} value={draft.places.riga.join(", ")} onChange={(v) => edit((d) => { d.places.riga = v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 300); })} /></label>
      </Sec>

      {/* ---------------- live example */}
      <section className="card p-4">
        <h3 className="text-h">{t("estimates.formulas.example")}</h3>
        <p className="mt-1 text-small text-muted">{t("estimates.formulas.exampleHint")}</p>
        <div className="mt-2 flex flex-wrap items-end gap-2 text-small">
          <label className="w-24">W, м<NumCell label="W" value={ex.w} required={ex.w} max={30} onChange={(v) => setEx((e) => ({ ...e, w: v ?? e.w }))} /></label>
          <label className="w-24">H, м<NumCell label="H" value={ex.h} required={ex.h} max={30} onChange={(v) => setEx((e) => ({ ...e, h: v ?? e.h }))} /></label>
          <label className="w-44">{t("estimates.formulas.exFabric")}<TextCell label={t("estimates.formulas.exFabric")} list="fx-fabrics" value={ex.fabric} onChange={(v) => setEx((e) => ({ ...e, fabric: v }))} /></label>
          {!ex.roman && <label className="w-44">{t("estimates.formulas.exDense")}<TextCell label={t("estimates.formulas.exDense")} list="fx-fabrics" value={ex.dense} onChange={(v) => setEx((e) => ({ ...e, dense: v }))} /></label>}
          <label className="flex items-center gap-1"><input type="checkbox" checked={ex.cornice} onChange={(e) => setEx((x) => ({ ...x, cornice: e.target.checked }))} />{t("estimates.formulas.exCornice")}</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={ex.roman} onChange={(e) => setEx((x) => ({ ...x, roman: e.target.checked }))} />{t("estimates.ui.kindRoman")}</label>
          <datalist id="fx-fabrics">{items.filter((x) => x.kind === "fabric" && x.active).map((x) => <option key={x.id} value={x.name} />)}</datalist>
        </div>
        {example && (
          <table className="mt-3 w-full text-small">
            <tbody>
              {[...example.positions[0].lines, ...(example.positions[0].montage ? [example.positions[0].montage] : []), ...(example.delivery ? [example.delivery] : [])].map((l, i) => (
                <tr key={i} className={clsx("border-t border-line align-top", l.needs === "price" && "bg-warn/10")}>
                  <td className="py-1 pr-2 font-semibold">{l.name}</td>
                  <td className="pr-2 text-muted">{l.veids}</td>
                  <td className="pr-2 text-right tabular-nums">{n(l.qty)} {l.unit}</td>
                  <td className="pr-2 text-right tabular-nums">{eur(l.price)}</td>
                  <td className="pr-2 text-right tabular-nums">{eur(l.sum)}</td>
                  <td className="w-1/2 text-muted">{l.why}</td>
                </tr>
              ))}
              <tr className="border-t border-ink"><td className="py-1 font-semibold" colSpan={4}>{t("estimates.ui.totalWithDiscount")}</td><td className="text-right font-semibold tabular-nums">{eur(example.totals.total)}</td><td /></tr>
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
