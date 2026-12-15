"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusPill, useToast } from "@/components/ui/index";
import { useStepUp } from "@/components/security/step-up";
import { t } from "@/i18n";

type Account = {
  supplier: "zaluzi" | "dextera"; name: string; status: "off" | "ok" | "error"; fields: Record<string, string>; hasPassword: boolean;
  lastOkAt: string | null; lastCheckAt: string | null; lastError: string | null; products: number;
};
type Json = { ok?: boolean; error?: string; message?: string; stepUp?: boolean; account?: Account };

const URL_API = "/api/suppliers/accounts";

/** One card per supplier: status, the owner's fields (password write-only), «Сохранить и проверить» / «Проверить вход». */
export function SuppliersPanel({ accounts }: { accounts: Account[] }) {
  return <div className="space-y-4">{accounts.map((a) => <SupplierCard key={a.supplier} a={a} />)}{accounts.some((a) => a.status === "ok") && <SyncNow />}<SnapshotCard /></div>;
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
      {dialog}
    </section>
  );
}
