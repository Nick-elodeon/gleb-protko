"use client";
/**
 * «Цена от поставщика»: one dialog for a blind line of the estimate. Supplier → product (search, grouped by kind) → colour / fabric
 * (searchable) → the options that change the price (the rest under «Ещё параметры») → width × height (the window's size prefilled;
 * ZALUZI.LV in cm, Dextera in m). The price is asked as soon as everything is chosen; the dialog shows the purchase, the formula
 * «закупка × 1,21 × 2» with its numbers, the price for the estimate and where the price comes from (live / saved / snapshot).
 * One primary button: «Поставить цену».
 */
import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import { renderFx, type Fx } from "@/lib/estimates/formula";
import type { SupplierLink } from "@/lib/estimates/types";
import type { ProductView, UiField, UiOption } from "@/lib/suppliers/types";
import { t } from "@/i18n";

type SupplierId = "zaluzi" | "dextera" | "anwis";
type Account = { supplier: SupplierId; name: string; status: "off" | "ok" | "error" };
type Item = { key: string; kind: string; path: string[]; title: string };
type Answer = {
  purchase: number | null; list?: number | null; allowed: boolean; source: "live" | "cache" | "snapshot" | "pricelist"; at: string; note?: string; missing?: string[]; choices: Record<string, string>; sell: number | null; fx: Fx | null;
  /** ANWIS: the edition, why a size is refused, the size charged (the next listed one), extras without a price at this size. */
  edition?: string; why?: "above" | "notProduced" | "group" | "unknown" | null; charged?: { w: number; h: number } | null; skipped?: string[];
};

export type SupplierApply = { link: SupplierLink; sell: number; purchase: number | null; name: string; variant: string };

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const NAMES: Record<SupplierId, string> = { zaluzi: "ZALUZI.LV", dextera: "Dextera", anwis: "Anwis" };

/** «живая цена, 14.12 09:14» / «сохранённая цена от …» / «по снимку от 14.12.2026». */
export function sourceText(l: Pick<SupplierLink, "source" | "at"> & { edition?: string }): string {
  const d = new Date(l.at);
  if (l.source === "pricelist") return t("suppliers.src.pricelist", { ed: l.edition ?? "", at: Number.isNaN(d.getTime()) ? l.at : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Riga" }) });
  if (Number.isNaN(d.getTime())) return "";
  const opts: Intl.DateTimeFormatOptions = l.source === "snapshot" ? { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Riga" } : { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Riga" };
  const at = d.toLocaleString("ru-RU", opts);
  return l.source === "live" ? t("suppliers.src.live", { at }) : l.source === "cache" ? t("suppliers.src.cache", { at }) : t("suppliers.src.snapshot", { at });
}

/** A line that is a blind (offer «Цена от поставщика» under its name); the same words as the smart fill. */
export const looksLikeBlind = (s: string) => /žalūz|жалюз|rullo|рулон|plis|плисс|kaset|кассет|rolet|tīkl|москит/iu.test(s);

/** The estimate line's name by the product kind (the sheet's words). */
function lineName(kind: string): string {
  const k = kind.toLowerCase();
  if (/day.?night|day & night|impresja|день|zebra|d\/n/.test(k)) return "D/N žalūzija";
  if (/рол|roller|rullo/.test(k)) return "Rullo žalūzija";
  if (/плисс|pleat|plis/.test(k)) return "Plisētas žalūzijas";
  if (/вертик|vertical/.test(k)) return "Vertikālā žalūzija";
  if (/дерев|wood|koka|bamboo/.test(k)) return "Koka žalūzija";
  if (/москит|net/.test(k)) return "Moskītu tīkls";
  if (/римск|roman/.test(k)) return "Romiešu žalūzija";
  return "Žalūzija";
}

const optionsOf = (f: UiField, choices: Record<string, string>): UiOption[] => (f.parent && f.byParent ? f.byParent[choices[f.parent] ?? ""] ?? Object.values(f.byParent)[0] ?? [] : f.options);
const defaultsOf = (p: ProductView, keep: Record<string, string> = {}): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const f of p.fields) {
    const opts = optionsOf(f, out);
    const k = keep[f.id];
    if (k !== undefined && (opts.length === 0 || opts.some((o) => o.id === k))) { out[f.id] = k; continue; }
    const d = opts.find((o) => o.def) ?? (f.required || f.kind === "colour" ? opts[0] : undefined);
    if (d) out[f.id] = d.id;
  }
  return out;
};

export function SupplierDialog({ open, onClose, link, w, h, rules, anwis, canCost, onApply }: {
  open: boolean; onClose: () => void; link: SupplierLink | null; w: number | null; h: number | null;
  rules: { vat: number; markup: number; transport: number };
  /** ANWIS rules of the estimate: price list × (1 − discount) × markup; transport once per estimate (fee line). */
  anwis: { discount: number; markup: number; transport: number }; canCost: boolean; onApply: (r: SupplierApply) => void;
}) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [supplier, setSupplier] = useState<SupplierId | null>(link?.supplier ?? null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [q, setQ] = useState("");
  const [key, setKey] = useState<string | null>(link?.product ?? null);
  const [product, setProduct] = useState<ProductView | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>(link?.choices ?? {});
  const [sw, setSw] = useState(""); const [sh, setSh] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // open: who is connected; the supplier of the link, else the first connected one
  useEffect(() => {
    if (!open) return;
    setAnswer(null); setErr(null); setQ("");
    setKey(link?.product ?? null); setChoices(link?.choices ?? {}); setProduct(null);
    void api<{ accounts: Account[] }>("/api/suppliers/catalog").then((r) => {
      setAccounts(r.accounts);
      setSupplier(link?.supplier ?? r.accounts.find((a) => a.status === "ok")?.supplier ?? r.accounts[0]?.supplier ?? null);
    }).catch((e) => setErr(errorMessage(e)));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || !supplier) return;
    setItems(null);
    void api<{ products: Item[] }>(`/api/suppliers/catalog?supplier=${supplier}`).then((r) => setItems(r.products)).catch((e) => setErr(errorMessage(e)));
  }, [open, supplier]);

  // product → its choices (the link's ones kept when they still exist), the size in the supplier's unit
  useEffect(() => {
    if (!open || !supplier || !key) { setProduct(null); return; }
    void api<{ product: ProductView }>(`/api/suppliers/catalog?supplier=${supplier}&product=${encodeURIComponent(key)}`).then((r) => {
      setProduct(r.product);
      setChoices((c) => defaultsOf(r.product, link?.product === key ? link.choices : c));
      const W = link?.product === key ? link.w : w, H = link?.product === key ? link.h : h;
      const f = (m: number | null) => (m ? (r.product.unit === "cm" ? String(Math.round(m * 100)) : r.product.unit === "mm" ? String(Math.round(m * 1000)) : String(Math.round(m * 1000) / 1000)) : "");
      setSw(f(W)); setSh(f(H));
    }).catch((e) => { setErr(errorMessage(e)); setKey(null); });
  }, [open, supplier, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const toM = (s: string) => { const n = Number(s.replace(",", ".")); if (!Number.isFinite(n) || n <= 0) return null; return product?.unit === "cm" ? n / 100 : product?.unit === "mm" ? n / 1000 : n; };
  const wm = toM(sw), hm = toM(sh);

  // ask the price 0.5 s after the last change
  const seq = useRef(0);
  useEffect(() => {
    if (!open || !product || !wm || !hm) { setAnswer(null); return; }
    const my = ++seq.current;
    setAsking(true); setErr(null);
    const timer = setTimeout(async () => {
      try {
        const r = await api<Answer>("/api/suppliers/price", { method: "POST", body: { supplier: product.supplier, product: product.key, choices, w: wm, h: hm, rules, anwis } });
        if (my === seq.current) setAnswer(r);
      } catch (e) { if (my === seq.current) { setAnswer(null); setErr(errorMessage(e)); } } finally { if (my === seq.current) setAsking(false); }
    }, 500);
    return () => clearTimeout(timer);
  }, [open, product, choices, wm, hm]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (items ?? []).filter((i) => { const s = i.path.join(" ").toLowerCase(); return words.every((x) => s.includes(x)); }).slice(0, 300);
  }, [items, q]);
  const groups = useMemo(() => { const m = new Map<string, Item[]>(); for (const i of list) m.set(i.kind, [...(m.get(i.kind) ?? []), i]); return [...m.entries()]; }, [list]);

  const acc = accounts?.find((a) => a.supplier === supplier);
  const priceFields = product?.fields.filter((f) => f.price) ?? [];
  const moreFields = product?.fields.filter((f) => !f.price) ?? [];
  const ready = !!answer && answer.allowed && answer.sell !== null && !!product && !!wm && !!hm;

  const apply = () => {
    if (!ready || !answer || !product || !wm || !hm) return;
    const picked = product.fields.filter((f) => f.kind === "colour" || f.price).map((f) => optionsOf(f, answer.choices).find((o) => o.id === answer.choices[f.id])?.text).filter(Boolean) as string[];
    const title = product.path.join(" · ");
    const choiceText = picked.join("; ").slice(0, 300);
    onApply({
      sell: answer.sell!, purchase: answer.purchase, name: lineName(product.supplier === "anwis" ? product.path.join(" ") : product.path[0] ?? product.title),
      variant: [product.title, picked[picked.length > 1 ? 1 : 0] ?? ""].filter(Boolean).join(", ").slice(0, 160),
      link: { supplier: product.supplier, product: product.key, title: title.slice(0, 240), choices: answer.choices, choiceText, w: wm, h: hm, purchase: answer.purchase, list: answer.list ?? null, source: answer.source, at: answer.at, ...(answer.edition ? { edition: answer.edition } : {}), fx: answer.fx },
    });
  };

  const setChoice = (id: string, v: string) => setChoices((c) => (product ? defaultsOf(product, { ...c, [id]: v }) : { ...c, [id]: v }));
  const unit = product?.unit === "cm" ? t("suppliers.dlg.cm") : product?.unit === "mm" ? t("suppliers.dlg.mm") : t("suppliers.dlg.m");
  const isAnwis = product?.supplier === "anwis";

  return (
    <Dialog open={open} onClose={onClose} size="lg" align="top" persistent title={t("suppliers.dlg.title")}
      footer={<>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>{t("suppliers.dlg.cancel")}</button>
        <button type="button" className="btn-primary min-h-[44px]" disabled={!ready} onClick={apply}>{t("suppliers.dlg.apply")}</button>
      </>}>
      <div className="space-y-4 text-small">
        {/* 1. supplier */}
        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t("suppliers.dlg.supplier")}>
          {(accounts ?? []).map((a) => (
            <button key={a.supplier} type="button" role="radio" aria-checked={supplier === a.supplier}
              className={clsx("rounded-full border px-3 py-1.5", supplier === a.supplier ? "border-ink bg-ink text-white" : "border-line bg-white hover:border-ink")}
              onClick={() => { if (a.supplier !== supplier) { setSupplier(a.supplier); setKey(null); setChoices({}); } }}>
              {a.name}{a.status !== "ok" && <span className="ml-1 opacity-70">· {a.status === "error" ? t("suppliers.st.error").toLowerCase() : t("suppliers.dlg.notConnected")}</span>}
            </button>
          ))}
        </div>
        {acc && acc.status !== "ok" && <p className="text-warn-text">{t("suppliers.dlg.connectHint")} <a href="/settings/suppliers" className="font-semibold underline">{t("suppliers.dlg.connectLink")}</a></p>}

        {/* 2. product */}
        {!product ? (
          <div className="space-y-2">
            <input autoFocus className="input w-full" placeholder={t("suppliers.dlg.search")} aria-label={t("suppliers.dlg.search")} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="max-h-[45vh] overflow-auto rounded-lg border border-line">
              {items === null ? <p className="p-3 text-muted">…</p> : items.length === 0 ? <p className="p-3 text-muted">{t("suppliers.dlg.noProducts")}</p> : groups.length === 0 ? <p className="p-3 text-muted">{t("suppliers.dlg.nothing")}</p> : groups.map(([kind, xs]) => (
                <div key={kind}>
                  <div className="sticky top-0 bg-stone px-3 py-1 text-micro font-semibold text-muted">{kind}</div>
                  <ul>{xs.map((i) => <li key={i.key}><button type="button" className="w-full px-3 py-1.5 text-left hover:bg-stone" onClick={() => setKey(i.key)}>{i.path.slice(1).join(" · ") || i.title}</button></li>)}</ul>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{product.path.join(" · ")}</span>
              <button type="button" className="btn-quiet" onClick={() => { setKey(null); setProduct(null); setAnswer(null); }}>{t("suppliers.dlg.change")}</button>
            </div>
            {priceFields.map((f) => <FieldInput key={f.id} f={f} choices={choices} set={setChoice} />)}
            {moreFields.length > 0 && (
              <details className="rounded-lg border border-line px-3 py-2">
                <summary className="cursor-pointer text-muted">{t("suppliers.dlg.more")} ({moreFields.length})</summary>
                <div className="mt-2 space-y-3">{moreFields.map((f) => <FieldInput key={f.id} f={f} choices={choices} set={setChoice} />)}</div>
              </details>
            )}
            {/* 3. size */}
            <fieldset className="flex flex-wrap items-end gap-3">
              <legend className="mb-1 text-micro text-muted">{t("suppliers.dlg.size")}</legend>
              <label className="block"><span className="block text-micro text-muted">{t("suppliers.dlg.width")}, {unit}</span>
                <input className="input w-28 text-right tabular-nums" inputMode="decimal" value={sw} onChange={(e) => setSw(e.target.value)} /></label>
              <span className="pb-2">×</span>
              <label className="block"><span className="block text-micro text-muted">{t("suppliers.dlg.height")}, {unit}</span>
                <input className="input w-28 text-right tabular-nums" inputMode="decimal" value={sh} onChange={(e) => setSh(e.target.value)} /></label>
            </fieldset>
            {product.limits && (product.limits.wMax || product.limits.hMax) ? (
              <p className="text-micro text-muted">{t("suppliers.dlg.limits", { w: `${product.limits.wMin ?? "?"}–${product.limits.wMax ?? "?"} ${unit}`, h: `${product.limits.hMin ?? "?"}–${product.limits.hMax ?? "?"} ${unit}` })}{isAnwis ? ` ${t("suppliers.anwis.roundUp")}` : ""}</p>
            ) : null}

            {/* 4. the price */}
            <div className="rounded-lg border border-line bg-stone/40 p-3" aria-live="polite">
              {asking ? <p className="text-muted">{t("suppliers.dlg.loading")}</p>
                : err ? <p className="text-bad-text">{err}</p>
                  : !answer ? <p className="text-muted">{t("suppliers.dlg.pickAll")}</p>
                    : answer.missing?.length ? <p role="alert" className="font-semibold text-bad-text">{t("suppliers.dlg.pickRequired", { names: answer.missing.join(", ") })}</p>
                    : !answer.allowed ? <p role="alert" className="font-semibold text-bad-text">{answer.why === "above" ? t("suppliers.anwis.above") : answer.why === "notProduced" ? t("suppliers.anwis.notProduced") : answer.why === "group" ? t("suppliers.anwis.badGroup") : t("suppliers.dlg.notAllowed")}</p>
                      : (
                        <div className="space-y-1">
                          {canCost && answer.purchase !== null && answer.fx && (
                            <>
                              {isAnwis && answer.list != null
                                ? <div className="flex justify-between gap-3"><span className="text-muted">{t("suppliers.anwis.listPrice")}</span><span className="tabular-nums">{eur(answer.list)}</span></div>
                                : <div className="flex justify-between gap-3"><span className="text-muted">{t("suppliers.dlg.purchase")}</span><span className="tabular-nums">{eur(answer.purchase)}</span></div>}
                              <div className="flex justify-between gap-3"><span className="text-muted">{t("suppliers.dlg.formula")}</span><span className="font-mono tabular-nums">{renderFx(answer.fx).replace(/\./g, ",")}</span></div>
                              {isAnwis && <p className="text-right text-micro text-muted">{t("suppliers.anwis.fxHint", { d: String(Math.round((1 - anwis.discount) * 1000) / 1000).replace(".", ","), m: String(anwis.markup).replace(".", ",") })}</p>}
                            </>
                          )}
                          <div className="flex items-baseline justify-between gap-3 border-t border-line pt-1"><span className="font-semibold">{t("suppliers.dlg.total")}</span><b className="text-h tabular-nums">{answer.sell !== null ? eur(answer.sell) : "—"}</b></div>
                          {isAnwis && answer.charged && <p className="text-micro text-muted">{t("suppliers.anwis.charged", { w: answer.charged.w, h: answer.charged.h })}</p>}
                          {isAnwis && anwis.transport > 0 && <p className="text-micro text-muted">{t("suppliers.anwis.transportNote", { p: eur(anwis.transport) })}</p>}
                          {isAnwis && !!answer.skipped?.length && <p className="text-micro text-warn-text">{t("suppliers.anwis.skipped", { list: answer.skipped.join(", ") })}</p>}
                          <p className={clsx("text-micro", answer.source === "live" || (answer.source === "pricelist" && answer.note !== "outdated") ? "text-muted" : "text-warn-text")}>
                            {answer.source === "pricelist" ? sourceText(answer) : `${NAMES[product.supplier as SupplierId] ?? product.supplier} · ${sourceText(answer)}`}{answer.note === "outdated" ? ` · ${t("suppliers.anwis.outdated")}` : answer.note && answer.source !== "live" && answer.source !== "pricelist" ? ` · ${answer.note === "login" ? t("suppliers.note.login") : t("suppliers.note.noanswer")}` : ""}
                          </p>
                        </div>
                      )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function FieldInput({ f, choices, set }: { f: UiField; choices: Record<string, string>; set: (id: string, v: string) => void }) {
  const opts = optionsOf(f, choices);
  const [q, setQ] = useState("");
  const id = `sup-f-${f.id}`;
  if (f.kind === "colour") {
    const words = q.trim().toLowerCase();
    const shown = (words ? opts.filter((o) => `${o.text} ${o.group ?? ""}`.toLowerCase().includes(words)) : opts).slice(0, 400);
    const cur = opts.find((o) => o.id === choices[f.id]);
    if (cur && !shown.includes(cur)) shown.unshift(cur);
    return (
      <div className="space-y-1">
        <label htmlFor={id} className="block text-micro text-muted">{f.label}</label>
        <input className="input w-full" placeholder={t("suppliers.dlg.searchOption")} aria-label={`${f.label}: ${t("suppliers.dlg.searchOption")}`} value={q} onChange={(e) => setQ(e.target.value)} />
        <select id={id} size={Math.min(6, Math.max(2, shown.length))} className="input w-full" value={choices[f.id] ?? ""} onChange={(e) => set(f.id, e.target.value)}>
          {shown.map((o) => <option key={o.id} value={o.id}>{o.text}{o.group && !o.text.includes(`[${o.group}]`) ? ` · ${o.group}` : ""}</option>)}
        </select>
      </div>
    );
  }
  if (f.kind === "select") return (
    <label className="block"><span className="block text-micro text-muted">{f.label}</span>
      <select id={id} className="input w-full" value={choices[f.id] ?? ""} onChange={(e) => set(f.id, e.target.value)}>
        {!f.required && <option value="">—</option>}
        {opts.map((o) => <option key={o.id} value={o.id}>{o.text}</option>)}
      </select>
    </label>
  );
  if (f.kind === "check") return (
    <label className="flex items-center gap-2"><input type="checkbox" checked={choices[f.id] === "true"} onChange={(e) => set(f.id, e.target.checked ? "true" : "")} />{f.label}</label>
  );
  return (
    <label className="block"><span className="block text-micro text-muted">{f.label}</span>
      <input className="input w-full" value={choices[f.id] ?? ""} onChange={(e) => set(f.id, e.target.value)} /></label>
  );
}
