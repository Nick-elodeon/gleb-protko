"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusPill, useToast } from "@/components/ui/index";
import { useStepUp } from "@/components/security/step-up";
import { t } from "@/i18n";

type Account = {
  supplier: "zaluzi" | "dextera"; /** The supplier's own formula (rules.zaluzi / rules.dextera): PVN ×, markup ×, transport cents per estimate. */ rules: { vat: number; markup: number; transport: number }; name: string; status: "off" | "ok" | "error"; fields: Record<string, string>; hasPassword: boolean;
  lastOkAt: string | null; lastCheckAt: string | null; lastError: string | null; products: number;
};
type Json = { ok?: boolean; error?: string; message?: string; stepUp?: boolean; account?: Account };

const URL_API = "/api/suppliers/accounts";

/** What the settings page knows about ANWIS (no login: its published price list). */
export type AnwisInfo = {
  edition: string; validFrom: string; products: number; checkedAt: string | null; status: "off" | "ok" | "error"; error: string | null;
  outdated: boolean; changedAt: string | null; nextUrl: string | null; rules: { discount: number; markup: number; transport: number };
};

/** One card per supplier: status, the owner's fields (password write-only), «Сохранить и проверить» / «Проверить вход». */
export function SuppliersPanel({ accounts, anwis }: { accounts: Account[]; anwis?: AnwisInfo }) {
  return <div className="space-y-4">{accounts.map((a) => <SupplierCard key={a.supplier} a={a} />)}{anwis && <AnwisCard a={anwis} />}{accounts.some((a) => a.status === "ok") && <SyncNow />}<SnapshotCard /></div>;
}

const num = (v: number) => String(Math.round(v * 1000) / 1000).replace(".", ",");
const parseNum = (s: string) => { const n = Number(s.replace(",", ".").trim()); return Number.isFinite(n) ? n : NaN; };

/** Rules saved as the defaults of new estimates (the same call as «сохранить по умолчанию» of an estimate formula). */
async function saveDefaults(entries: readonly (readonly [string, number])[]): Promise<boolean> {
  for (const [key, value] of entries) {
    const r = await fetch("/api/estimates/catalog", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "default", key, value }) });
    if (!r.ok) return false;
  }
  return true;
}

/**
 * The supplier's own formula under its card (owner 15.12): «Цена в смете: закупка × 1,21 (PVN) × 2», PVN, markup and transport per
 * estimate editable, «Сохранить для новых смет». Existing estimates keep their saved prices.
 */
function FormulaBlock({ supplier, rules }: { supplier: "zaluzi" | "dextera"; rules: { vat: number; markup: number; transport: number } }) {
  const router = useRouter(); const toast = useToast(); const [pending, start] = useTransition();
  const [vat, setVat] = useState(num(rules.vat));
  const [mk, setMk] = useState(num(rules.markup));
  const [tr, setTr] = useState(num(rules.transport / 100));
  const save = () => start(async () => {
    const v = parseNum(vat), m = parseNum(mk), x = parseNum(tr);
    if (!(v >= 1 && v <= 3) || !(m > 0 && m <= 20) || !(x >= 0 && x <= 10000)) { toast.show({ text: t("suppliers.formula.bad"), tone: "bad" }); return; }
    if (!(await saveDefaults([[`rules:${supplier}.vat`, v], [`rules:${supplier}.markup`, m], [`rules:${supplier}.transport`, x]]))) { toast.show({ text: t("suppliers.anwis.card.saveFail"), tone: "bad" }); return; }
    toast.ok(t("suppliers.anwis.card.saved"));
    router.refresh();
  });
  return (
    <div className="space-y-3 border-t border-line pt-3" data-testid={`supplier-${supplier}-formula`}>
      <p className="text-sm">{t("suppliers.formula.line", { vat: num(rules.vat), m: num(rules.markup) })}{rules.transport > 0 ? ` ${t("suppliers.formula.transport", { tr: num(rules.transport / 100) })}` : ""}</p>
      <form className="flex flex-wrap items-end gap-3" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="block"><span className="block text-xs text-muted">{t("suppliers.formula.vat")}</span><input className="input w-24 text-right tabular-nums" inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} /></label>
        <label className="block"><span className="block text-xs text-muted">{t("suppliers.anwis.card.markup")}</span><input className="input w-24 text-right tabular-nums" inputMode="decimal" value={mk} onChange={(e) => setMk(e.target.value)} /></label>
        <label className="block"><span className="block text-xs text-muted">{t("suppliers.formula.transportField")}</span><input className="input w-28 text-right tabular-nums" inputMode="decimal" value={tr} onChange={(e) => setTr(e.target.value)} /></label>
        <button className="btn min-h-[44px]" type="submit" disabled={pending}>{t("suppliers.anwis.card.save")}</button>
      </form>
    </div>
  );
}

/**
 * ANWIS: no login — the edition of its price list, when the nightly check last looked at the PDF, «new price list» when it changed,
 * and the formula «прайс × 0,7 × 1,7» + transport once per estimate. Discount, markup and transport are rules (new estimates).
 */
function AnwisCard({ a }: { a: AnwisInfo }) {
  const router = useRouter(); const toast = useToast(); const [pending, start] = useTransition();
  const [disc, setDisc] = useState(num(a.rules.discount * 100));
  const [mk, setMk] = useState(num(a.rules.markup));
  const [tr, setTr] = useState(num(a.rules.transport / 100));
  const save = () => start(async () => {
    const d = parseNum(disc), m = parseNum(mk), x = parseNum(tr);
    if (!(d >= 0 && d < 95) || !(m > 0 && m <= 20) || !(x >= 0 && x <= 10000)) { toast.show({ text: t("suppliers.anwis.card.bad"), tone: "bad" }); return; }
    if (!(await saveDefaults([["rules:anwis.discount", d / 100], ["rules:anwis.markup", m], ["rules:anwis.transport", x]]))) { toast.show({ text: t("suppliers.anwis.card.saveFail"), tone: "bad" }); return; }
    toast.ok(t("suppliers.anwis.card.saved"));
    router.refresh();
  });
  const k = (1 - a.rules.discount);
  return (
    <section className="card space-y-3 p-4" aria-labelledby="sup-anwis-h" data-testid="supplier-anwis">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="sup-anwis-h" className="text-lg font-semibold">Anwis</h2>
        {a.outdated ? <StatusPill tone="problem">{t("suppliers.anwis.card.newList")}</StatusPill> : <StatusPill tone="done">{t("suppliers.anwis.card.ok")}</StatusPill>}
      </div>
      <p className="text-sm">{t("suppliers.anwis.card.edition", { ed: a.edition, from: a.validFrom, checked: a.checkedAt ?? t("suppliers.anwis.card.never") })}</p>
      <p className="text-xs text-muted">{t("suppliers.anwis.card.lead", { n: a.products })}</p>
      {a.outdated && <p role="status" className="text-sm text-warn-text">{a.nextUrl ? t("suppliers.anwis.card.next", { url: a.nextUrl }) : t("suppliers.anwis.card.changed", { at: a.changedAt ?? "" })} {t("suppliers.anwis.card.manual")}</p>}
      {a.status === "error" && a.error && <p role="status" className="text-sm text-warn-text">{t("suppliers.anwis.card.checkFail")}<span className="block text-xs text-muted">{t("suppliers.st.why", { why: a.error })}</span></p>}
      <p className="text-sm">{t("suppliers.anwis.card.formula", { k: num(k), m: num(a.rules.markup), tr: num(a.rules.transport / 100) })}</p>
      <form className="flex flex-wrap items-end gap-3" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="block"><span className="block text-xs text-muted">{t("suppliers.anwis.card.discount")}</span><input className="input w-24 text-right tabular-nums" inputMode="decimal" value={disc} onChange={(e) => setDisc(e.target.value)} /></label>
        <label className="block"><span className="block text-xs text-muted">{t("suppliers.anwis.card.markup")}</span><input className="input w-24 text-right tabular-nums" inputMode="decimal" value={mk} onChange={(e) => setMk(e.target.value)} /></label>
        <label className="block"><span className="block text-xs text-muted">{t("suppliers.anwis.card.transport")}</span><input className="input w-24 text-right tabular-nums" inputMode="decimal" value={tr} onChange={(e) => setTr(e.target.value)} /></label>
        <button className="btn min-h-[44px]" type="submit" disabled={pending}>{t("suppliers.anwis.card.save")}</button>
      </form>
    </section>
  );
}

/** «Обновить каталог сейчас»: the nightly sync (catalog of every connected supplier + price check) started now. */
function SyncNow() {
  const toast = useToast(); const [pending, start] = useTransition();
  const run = () => start(async () => {
    const r = await fetch(URL_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "syncNow" }) });
    if (r.ok) toast.ok(t("suppliers.sync.started")); else toast.show({ text: t("suppliers.toast.fail"), tone: "bad" });
  });
  return (
    <section className="card flex flex-wrap items-center justify-between gap-3 p-4" data-testid="supplier-sync">
      <p className="text-sm text-muted">{t("suppliers.sync.lead")}</p>
      <button type="button" className="btn min-h-[44px]" disabled={pending} onClick={run}>{t("suppliers.sync.btn")}</button>
    </section>
  );
}

/** «Запасные цены»: a price snapshot file (JSON) → fallback prices when the supplier does not answer. Live prices always win. */
function SnapshotCard() {
  const router = useRouter(); const toast = useToast(); const [pending, start] = useTransition();
  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    start(async () => {
      let n = 0;
      for (const f of Array.from(files)) {
        // a whole crawl is several MB: send it in parts of 20 products (each part is a complete small file of the same supplier)
        let parts: string[];
        try {
          const all = JSON.parse(await f.text()) as Record<string, unknown> & { products?: unknown };
          const list = all.products && typeof all.products === "object" ? Object.entries(all.products as Record<string, unknown>) : [];
          parts = [];
          for (let i = 0; i < list.length; i += 20) parts.push(JSON.stringify({ ...all, products: Object.fromEntries(list.slice(i, i + 20)) }));
          if (!parts.length) parts = [JSON.stringify(all)];
        } catch { toast.show({ text: `${f.name}: ${t("suppliers.snap.bad")}`, tone: "bad" }); continue; }
        for (const body of parts) {
          const r = await fetch("/api/suppliers/snapshot", { method: "POST", headers: { "content-type": "application/json" }, body });
          const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string; report?: { products: number }[] };
          if (!r.ok || j.ok === false) { toast.show({ text: `${f.name}: ${j.error ?? j.message ?? `${t("suppliers.snap.fail")} (HTTP ${r.status})`}`, tone: "bad" }); break; }
          n += (j.report ?? []).reduce((a, x) => a + x.products, 0);
        }
      }
      if (n) toast.ok(t("suppliers.snap.done", { n }));
      router.refresh();
    });
  };
  return (
    <section className="card space-y-2 p-4" aria-labelledby="sup-snap-h" data-testid="supplier-snapshot">
      <h2 id="sup-snap-h" className="text-lg font-semibold">{t("suppliers.snap.title")}</h2>
      <p className="text-sm text-muted">{t("suppliers.snap.lead")}</p>
      <label className={`btn min-h-[44px] inline-flex cursor-pointer items-center ${pending ? "pointer-events-none opacity-60" : ""}`}>
        {pending ? t("suppliers.snap.loading") : t("suppliers.snap.pick")}
        <input type="file" accept="application/json,.json" multiple className="sr-only" disabled={pending} onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
      </label>
    </section>
  );
}

function SupplierCard({ a }: { a: Account }) {
  const router = useRouter(); const toast = useToast(); const { guard, dialog } = useStepUp(); const [pending, start] = useTransition();
  const [company, setCompany] = useState(a.fields.company ?? "");
  const [login, setLogin] = useState(a.fields.login ?? "");
  const [pass, setPass] = useState("");
  // owner 15.12: the ZALUZI.LV portal logs in with e-mail and password only — no company field
  const needsCompany = false;
  async function post(body: object) {
    const r = await fetch(URL_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Json };
  }
  const run = (body: object, secured: boolean, done: (j: Json) => string | null) => start(async () => {
    const r = secured ? await guard(() => post(body), (x) => x.status === 403 && x.j.stepUp === true) : await post(body);
    setPass("");
    if (!r.ok || r.j.ok === false) { toast.show({ text: r.j.error ?? r.j.message ?? t("suppliers.toast.fail"), tone: "bad" }); router.refresh(); return; }
    const text = done(r.j);
    if (text) { if (r.j.account?.status === "ok" || !r.j.account) toast.ok(text); else toast.show({ text, tone: "bad" }); }
    router.refresh();
  });
  const save = () => {
    if ((needsCompany && !company.trim()) || !login.trim() || (!a.hasPassword && !pass)) { toast.show({ text: t("suppliers.err.fill"), tone: "bad" }); return; }
    run({ action: "save", supplier: a.supplier, login, ...(needsCompany ? { company } : {}), ...(pass ? { password: pass } : {}) }, true, (j) => (j.account?.status === "ok" ? t("suppliers.toast.ok") : t("suppliers.toast.fail")));
  };
  const id = (f: string) => `sup-${a.supplier}-${f}`;
  return (
    <section className="card space-y-3 p-4" aria-labelledby={id("h")} data-testid={`supplier-${a.supplier}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={id("h")} className="text-lg font-semibold">{a.name}</h2>
        {a.status === "ok" ? <StatusPill tone="done">{t("suppliers.st.ok")}</StatusPill> : a.status === "error" ? <StatusPill tone="problem">{t("suppliers.st.error")}</StatusPill> : <StatusPill tone="muted">{t("suppliers.st.off")}</StatusPill>}
        {a.lastCheckAt && <span className="text-xs text-muted">{t("suppliers.st.checked", { at: a.lastCheckAt })}</span>}
      </div>
      {a.status === "error" && <p role="status" className="text-sm text-bad-text">{t("suppliers.st.errorText")}</p>}
      {a.status !== "error" && a.lastError?.startsWith("network") && <p role="status" className="text-sm text-warn-text">{t("suppliers.st.network")}{a.lastError.includes("|") && <span className="block text-xs text-muted">{t("suppliers.st.why", { why: a.lastError.split("|").slice(1).join("|") })}</span>}</p>}
      <form className="space-y-2" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="block text-xs text-muted" htmlFor={id("login")}>{t("suppliers.f.email")}</label>
        <input id={id("login")} className="input w-full" autoComplete="off" inputMode="email" value={login} onChange={(e) => setLogin(e.target.value)} required />
        <label className="block text-xs text-muted" htmlFor={id("pass")}>{t("suppliers.f.password")}</label>
        <input id={id("pass")} className="input w-full" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={a.hasPassword ? "••••••••" : ""} />
        {a.hasPassword && <p className="text-xs text-muted">{t("suppliers.f.passwordSaved")}</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          <button className="btn-primary min-h-[44px]" type="submit" disabled={pending}>{t("suppliers.btn.save")}</button>
          {a.hasPassword && <button type="button" className="btn min-h-[44px]" disabled={pending} onClick={() => run({ action: "check", supplier: a.supplier }, false, (j) => (j.account?.status === "ok" ? t("suppliers.toast.ok") : t("suppliers.toast.fail")))}>{t("suppliers.btn.check")}</button>}
          {a.hasPassword && <button type="button" className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => run({ action: "clear", supplier: a.supplier }, true, () => t("suppliers.toast.cleared"))}>{t("suppliers.btn.clear")}</button>}
        </div>
      </form>
      <p className="text-xs text-muted">{a.products ? t("suppliers.st.catalog", { n: a.products }) : t("suppliers.st.catalogEmpty")}</p>
      <FormulaBlock supplier={a.supplier} rules={a.rules} />
      {dialog}
    </section>
  );
}
