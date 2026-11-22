"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusPill, useToast } from "@/components/ui/index";
import { Dialog } from "@/components/ui/dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { useStepUp } from "@/components/security/step-up";
import { fmtMoney } from "@/lib/money";
import { t } from "@/i18n";

type Json = Record<string, unknown> & { error?: string; stepUp?: boolean; message?: string; ok?: boolean };
export type AltegioPanelProps = {
  connection: { status: string; health: string; hint: string | null; checkedAt: string | null } | null;
  /** Keys are on the server only (the environment): it works, the owner can connect here to manage it. */
  envFallback: boolean;
  companyId: string | null;
  totals: { clients: number; records: number; passes: number; certificates: number; payments: number; paymentsCents: number; expenses: number; expensesCents: number };
  last: { status: string; step: string; startedAt: string; finishedAt: string | null; counts: Record<string, number>; errors: string[] } | null;
  lastNightly: { status: string; finishedAt: string | null } | null;
  defaultCompanyId: string;
  /** Who sends the automatic messages to Polar clients. */
  messagesBy: "altegio" | "panel";
};

const URL_API = "/api/integrations/altegio";

/** «Настройки → Altegio (Polar)»: the owner connects Altegio (login + password → a key of Altegio; the password is not stored), checks it and moves everything to the panel. */
export function AltegioPanel(p: AltegioPanelProps) {
  const router = useRouter(); const toast = useToast(); const { guard, dialog } = useStepUp(); const [pending, start] = useTransition();
  const [ask, setAsk] = useState<null | "altegio" | "panel">(null);
  const [partner, setPartner] = useState(""); const [company, setCompany] = useState(p.companyId ?? p.defaultCompanyId); const [login, setLogin] = useState(""); const [pass, setPass] = useState("");
  async function post(body: object) {
    const r = await fetch(URL_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Json };
  }
  const run = (body: object, ok: string | null, secured: boolean, after?: () => void) => start(async () => {
    const r = secured ? await guard(() => post(body), (x) => x.status === 403 && x.j.stepUp === true) : await post(body);
    after?.();
    if (!r.ok || r.j.ok === false) { toast.show({ text: r.j.error ?? r.j.message ?? t("altegio.panel.failed"), tone: "bad" }); router.refresh(); return; }
    toast.ok(ok ?? r.j.message ?? t("altegio.panel.done")); router.refresh();
  });
  const live = p.connection?.status === "active";
  const broken = p.connection && (p.connection.status === "broken" || p.connection.health === "broken");
  const running = p.last?.status === "running" || p.last?.status === "queued";
  const T = p.totals;
  return (
    <div className="space-y-5">
      <section className="card space-y-3 p-4" aria-labelledby="alt-h">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="alt-h" className="text-lg font-semibold">{t("altegio.panel.title")}</h2>
          <InfoTip text={t("altegio.panel.tip")} />
          {live && !broken ? <StatusPill tone="done">{t("altegio.panel.works")}</StatusPill> : broken ? <StatusPill tone="problem">{t("altegio.panel.reconnect")}</StatusPill> : p.envFallback ? <StatusPill tone="done">{t("altegio.panel.works")}</StatusPill> : <StatusPill tone="muted">{t("altegio.panel.off")}</StatusPill>}
        </div>
        <p className="text-sm text-muted">{t("altegio.panel.lead")}</p>
        {live && <p className="text-sm">{t("altegio.panel.connected", { id: p.companyId ?? "", hint: p.connection?.hint ?? "…" })}</p>}
        {!live && p.envFallback && <p className="text-sm text-muted">{t("altegio.panel.envNote")}</p>}
        {!live && (
          <form className="space-y-2" noValidate onSubmit={(e) => { e.preventDefault(); if (!partner.trim() || !company.trim() || !login.trim() || !pass) { toast.show({ text: t("altegio.panel.fillAll"), tone: "bad" }); return; } run({ action: "connect", partnerToken: partner, companyId: company, login, password: pass }, t("altegio.panel.connectedOk"), true, () => setPass("")); }}>
            <label className="block text-xs text-muted" htmlFor="alt-partner">{t("altegio.panel.partner")}</label>
            <input id="alt-partner" className="input w-full" type="password" autoComplete="off" value={partner} onChange={(e) => setPartner(e.target.value)} minLength={8} required />
            <label className="block text-xs text-muted" htmlFor="alt-company">{t("altegio.panel.company")}</label>
            <input id="alt-company" className="input w-full" inputMode="numeric" pattern="\d{1,12}" value={company} onChange={(e) => setCompany(e.target.value)} required />
            <label className="block text-xs text-muted" htmlFor="alt-login">{t("altegio.panel.login")}</label>
            <input id="alt-login" className="input w-full" autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} required />
            <label className="block text-xs text-muted" htmlFor="alt-pass">{t("altegio.panel.password")}</label>
            <input id="alt-pass" className="input w-full" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} required />
            <p className="text-xs text-muted">{t("altegio.panel.passwordNote")}</p>
            <button className="btn-primary min-h-[44px]" type="submit" disabled={pending}>{t("altegio.panel.connect")}</button>
          </form>
        )}
        {(live || p.envFallback) && (
          <div className="flex flex-wrap gap-2">
            <button className="btn min-h-[44px]" disabled={pending} onClick={() => run({ action: "check" }, null, false)}>{t("altegio.panel.check")}</button>
            <button className="btn-primary min-h-[44px]" disabled={pending || running} onClick={() => run({ action: "import" }, t("altegio.panel.importStarted"), false)}>{t("altegio.panel.import")}</button>
            {live && <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => run({ action: "disconnect" }, t("altegio.panel.disconnected"), true)}>{t("altegio.panel.disconnect")}</button>}
          </div>
        )}
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="alt-m" data-testid="altegio-messages">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="alt-m" className="text-lg font-semibold">{t("altegio.messages.title")}</h2>
          <InfoTip text={t("altegio.messages.tip")} />
        </div>
        <fieldset className="space-y-2" disabled={pending}>
          {(["altegio", "panel"] as const).map((v) => (
            <label key={v} className="flex min-h-[44px] items-start gap-2 text-sm">
              <input type="radio" name="alt-messages" className="mt-1" checked={p.messagesBy === v} onChange={() => { if (v !== p.messagesBy) setAsk(v); }} />
              <span><span className="font-semibold">{v === "altegio" ? t("altegio.messages.altegio") : t("altegio.messages.panel")}</span>
                <span className="block text-muted">{v === "altegio" ? t("altegio.messages.altegioText") : t("altegio.messages.panelText")}</span></span>
            </label>
          ))}
        </fieldset>
        {p.messagesBy === "altegio" && !(live || p.envFallback) && <p role="status" className="text-xs font-semibold text-warn-text">{t("altegio.messages.offline")}</p>}
        <Dialog open={ask !== null} onClose={() => setAsk(null)} title={ask === "panel" ? t("altegio.messages.askPanelTitle") : t("altegio.messages.askAltegioTitle")}
          description={ask === "panel" ? t("altegio.messages.askPanelText") : t("altegio.messages.askAltegioText")}
          footer={<>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setAsk(null)}>{t("altegio.messages.askNo")}</button>
            <button type="button" className="btn-primary min-h-[44px]" disabled={pending} onClick={() => { const by = ask; setAsk(null); if (by) run({ action: "messages", by }, t("altegio.messages.saved"), false); }}>{ask === "panel" ? t("altegio.messages.askPanelYes") : t("altegio.messages.askAltegioYes")}</button>
          </>} />
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="alt-p" data-testid="altegio-progress">
        <h2 id="alt-p" className="text-lg font-semibold">{t("altegio.progress.title")}</h2>
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          <li>{t("altegio.progress.clients", { n: T.clients })}</li>
          <li>{t("altegio.progress.records", { n: T.records })}</li>
          <li>{t("altegio.progress.passes", { n: T.passes })}</li>
          <li>{t("altegio.progress.certificates", { n: T.certificates })}</li>
          <li>{t("altegio.progress.payments", { n: T.payments, sum: fmtMoney(T.paymentsCents) })}</li>
          <li>{t("altegio.progress.expenses", { n: T.expenses, sum: fmtMoney(T.expensesCents) })}</li>
        </ul>
        {!p.last && <p className="text-sm text-muted">{t("altegio.progress.never")}</p>}
        {p.last && (
          <p className="text-sm">
            {p.last.status === "done" ? t("altegio.progress.doneAt", { at: p.last.finishedAt ?? p.last.startedAt })
              : p.last.status === "failed" ? t("altegio.progress.failedAt", { at: p.last.finishedAt ?? p.last.startedAt, step: p.last.step })
                : t("altegio.progress.running", { step: p.last.step })}
          </p>
        )}
        {p.last && p.last.errors.length > 0 && (
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{t("altegio.progress.errors")}</h3>
            <ul className="list-disc pl-5 text-sm text-bad-text">{p.last.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </div>
        )}
        <p className="text-xs text-muted">{p.lastNightly?.finishedAt ? t("altegio.progress.nightlyAt", { at: p.lastNightly.finishedAt }) : t("altegio.progress.nightlyNone")}</p>
      </section>
      {dialog}
    </div>
  );
}
