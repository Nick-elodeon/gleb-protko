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
  return <div className="space-y-4">{accounts.map((a) => <SupplierCard key={a.supplier} a={a} />)}</div>;
}

function SupplierCard({ a }: { a: Account }) {
  const router = useRouter(); const toast = useToast(); const { guard, dialog } = useStepUp(); const [pending, start] = useTransition();
  const [company, setCompany] = useState(a.fields.company ?? "");
  const [login, setLogin] = useState(a.fields.login ?? "");
  const [pass, setPass] = useState("");
  const needsCompany = a.supplier === "zaluzi";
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
      {a.status !== "error" && a.lastError === "network" && <p role="status" className="text-sm text-warn-text">{t("suppliers.st.network")}</p>}
      <form className="space-y-2" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        {needsCompany && (<>
          <label className="block text-xs text-muted" htmlFor={id("company")}>{t("suppliers.f.company")}</label>
          <input id={id("company")} className="input w-full" autoComplete="off" value={company} onChange={(e) => setCompany(e.target.value)} required />
        </>)}
        <label className="block text-xs text-muted" htmlFor={id("login")}>{a.supplier === "dextera" ? t("suppliers.f.email") : t("suppliers.f.login")}</label>
        <input id={id("login")} className="input w-full" autoComplete="off" inputMode={a.supplier === "dextera" ? "email" : undefined} value={login} onChange={(e) => setLogin(e.target.value)} required />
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
