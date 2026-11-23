"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusPill, useToast } from "@/components/ui/index";
import { Dialog } from "@/components/ui/dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { useStepUp } from "@/components/security/step-up";
import { t } from "@/i18n";

type Json = Record<string, unknown> & { error?: string; stepUp?: boolean; message?: string; ok?: boolean };
type Biz = "homestory" | "polar";
export type MailBoxRow = {
  id: string; address: string; business: Biz; status: string; health: string;
  checkedAt: string | null; lastPollAt: string | null; lastError: string | null; received: number; firstSyncDone: boolean;
};
export type MailPanelProps = { mailboxes: MailBoxRow[]; /** Postmark is set on the server: the connected box still goes first. */ postmark: boolean };

const URL_API = "/api/integrations/mail";
const APP_PASSWORDS = "https://myaccount.google.com/apppasswords";

/** «Настройки → Почта»: the owner connects a Gmail / Google Workspace box with an app password, checks it and disconnects it. */
export function MailPanel(p: MailPanelProps) {
  const router = useRouter(); const toast = useToast(); const { guard, dialog } = useStepUp(); const [pending, start] = useTransition();
  const [address, setAddress] = useState(""); const [pass, setPass] = useState(""); const [biz, setBiz] = useState<Biz>("homestory");
  const [ask, setAsk] = useState<MailBoxRow | null>(null);
  async function post(body: object) {
    const r = await fetch(URL_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Json };
  }
  const run = (body: object, ok: string | null, secured: boolean, after?: () => void) => start(async () => {
    const r = secured ? await guard(() => post(body), (x) => x.status === 403 && x.j.stepUp === true) : await post(body);
    after?.();
    if (!r.ok || r.j.ok === false) { toast.show({ text: r.j.error ?? r.j.message ?? t("mail.panel.failed"), tone: "bad" }); router.refresh(); return; }
    toast.ok(ok ?? r.j.message ?? t("mail.panel.failed")); router.refresh();
  });
  const bizName = (b: Biz) => (b === "polar" ? t("mail.biz.polar") : t("mail.biz.homestory"));
  return (
    <div className="space-y-5">
      <section className="card space-y-3 p-4" aria-labelledby="mail-h">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="mail-h" className="text-lg font-semibold">{t("mail.panel.title")}</h2>
          <InfoTip text={t("mail.panel.tip")} />
        </div>
        <p className="text-sm text-muted">{t("mail.panel.lead")}</p>
        {p.postmark && <p className="text-xs text-muted">{t("mail.panel.postmark")}</p>}
        <form className="space-y-2" noValidate onSubmit={(e) => {
          e.preventDefault();
          if (!address.trim() || !pass.trim()) { toast.show({ text: t("mail.panel.fillAll"), tone: "bad" }); return; }
          run({ action: "connect", address, password: pass, business: biz }, t("mail.panel.connectedOk"), true, () => setPass(""));
        }}>
          <label className="block text-xs text-muted" htmlFor="mail-address">{t("mail.panel.address")}</label>
          <input id="mail-address" className="input w-full" type="email" inputMode="email" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} required />
          <label className="block text-xs text-muted" htmlFor="mail-pass">{t("mail.panel.password")}</label>
          <input id="mail-pass" className="input w-full" type="password" autoComplete="new-password" spellCheck={false} value={pass} onChange={(e) => setPass(e.target.value)} required />
          <fieldset className="space-y-1">
            <legend className="text-xs text-muted">{t("mail.panel.business")}</legend>
            <div className="flex flex-wrap gap-4">
              {(["homestory", "polar"] as const).map((b) => (
                <label key={b} className="flex min-h-[44px] items-center gap-2 text-sm">
                  <input type="radio" name="mail-biz" checked={biz === b} onChange={() => setBiz(b)} />{bizName(b)}
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn-primary min-h-[44px]" type="submit" disabled={pending}>{t("mail.panel.connect")}</button>
          <p className="text-xs text-muted">{t("mail.panel.connectedNote")}</p>
        </form>
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mail-l" data-testid="mail-boxes">
        <h2 id="mail-l" className="text-lg font-semibold">{t("mail.panel.list")}</h2>
        {p.mailboxes.length === 0 && <p className="text-sm text-muted">{t("mail.panel.none")}</p>}
        <ul className="divide-y divide-line">
          {p.mailboxes.map((m) => {
            const broken = m.status === "broken" || m.health === "broken";
            return (
              <li key={m.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold [overflow-wrap:anywhere]">{m.address}</span>
                  <span className="text-sm text-muted">{bizName(m.business)}</span>
                  {broken ? <StatusPill tone="problem">{t("mail.panel.reconnect")}</StatusPill> : <StatusPill tone="done">{t("mail.panel.works")}</StatusPill>}
                </div>
                <p className="text-xs text-muted">
                  {m.lastPollAt ? t("mail.panel.lastPoll", { at: m.lastPollAt }) : t("mail.panel.neverPolled")}
                  {" · "}{t("mail.panel.received", { n: m.received })}
                  {m.lastPollAt && !m.firstSyncDone ? <>{" · "}{t("mail.panel.importing")}</> : null}
                </p>
                {m.lastError && <p className="text-xs font-semibold text-bad-text">{t("mail.panel.problem", { text: m.lastError })}</p>}
                <div className="flex flex-wrap gap-2">
                  <button className="btn min-h-[44px]" disabled={pending} onClick={() => run({ action: "check", id: m.id }, null, false)}>{t("mail.panel.check")}</button>
                  <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => setAsk(m)}>{t("mail.panel.disconnect")}</button>
                </div>
              </li>
            );
          })}
        </ul>
        <Dialog open={ask !== null} onClose={() => setAsk(null)} title={t("mail.panel.askTitle")} description={ask ? t("mail.panel.askText", { address: ask.address }) : ""}
          footer={<>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setAsk(null)}>{t("mail.panel.askNo")}</button>
            <button type="button" className="btn-primary min-h-[44px]" disabled={pending} onClick={() => { const m = ask; setAsk(null); if (m) run({ action: "disconnect", id: m.id }, t("mail.panel.disconnected"), true); }}>{t("mail.panel.askYes")}</button>
          </>} />
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mail-how" data-testid="mail-howto">
        <h2 id="mail-how" className="text-lg font-semibold">{t("mail.howto.title")}</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>{t("mail.howto.s1")}</li>
          <li>{t("mail.howto.s2")}</li>
          <li>{t("mail.howto.s3")}{" "}<a className="link font-semibold [overflow-wrap:anywhere]" href={APP_PASSWORDS} target="_blank" rel="noreferrer noopener">{APP_PASSWORDS.replace("https://", "")}</a></li>
          <li>{t("mail.howto.s4")}</li>
          <li>{t("mail.howto.s5")}</li>
          <li>{t("mail.howto.s6")}</li>
        </ol>
        <p className="text-sm text-muted">{t("mail.howto.workspace")}</p>
        <p className="text-sm text-muted">{t("mail.howto.normal")}</p>
      </section>
      {dialog}
    </div>
  );
}
