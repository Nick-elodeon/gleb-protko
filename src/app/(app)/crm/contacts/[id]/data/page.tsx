import { notFound } from "next/navigation";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { db, schema } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { ErasePanel, PrivacySwitches } from "@/components/data/erase-panel";
import { wizardOverview } from "@/lib/data/wizard";
import { OUTSIDE_NOTES } from "@/lib/data/erasure";
import { PURPOSE_LABEL } from "@/lib/consent/purposes";
import { REQUEST_KIND_LABEL } from "@/lib/data/entity-defs";
import { dm } from "@/lib/time";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(s);
const ACTION: Record<string, { word: string; cls: string }> = {
  delete: { get word() { return t("clients.data.udalim"); }, cls: "text-bad-text" }, pseudonymize: { get word() { return t("clients.data.ostanetsyaBezImeni"); }, cls: "text-warn-text" },
  scrub: { get word() { return t("clients.data.ochistimTeksty"); }, cls: "text-warn-text" }, keep: { get word() { return t("clients.data.ostanetsya"); }, cls: "text-muted" },
};
const STATUS: Record<string, string> = { get received() { return t("clients.data.poluchen"); }, get in_progress() { return t("clients.data.vRabote"); }, get done() { return t("clients.data.vypolnen"); }, get rejected() { return t("clients.data.otklonen"); } };

export default async function ClientDataPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const s = await getSession();
  const flags = await loadFeatureFlags();
  const back = { href: `/crm/contacts/${id}`, label: t("clients.data.kartochkaKlienta") };
  const head = <PageHeader title={t("clients.common.dannyeKlienta")} back={back} />;
  if (!s || !can(s, "data.manage")) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("clients.data.eksportIUdalenieDannyh")}</div></div>;
  if (flags["data.wizard"] === false) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("clients.data.masterDannyeKlientaVyklyuchen")}</div></div>;
  const [contact] = await db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!contact) notFound();
  const ov = await wizardOverview(id);
  const { plan } = ov;
  const granted = ov.consents.filter((c) => c.status === "granted").length;
  const rows = plan.steps.filter((x) => x.count > 0);
  return (
    <div className="page-form space-y-8">
      <PageHeader title={t("clients.data.dannyeKlienta", { name: contact.name || t("clients.data.bezImeni") })} back={back} />

      <section className="space-y-3" aria-labelledby="exp-h">
        <h2 id="exp-h" className="h2">{t("clients.data.vygruzit")}</h2>
        <p className="text-sm text-muted">{t("clients.data.zipArhivFaylyJson")}
          {ov.waivers > 0 && t("clients.data.anketyZdorovyaRasshifrovyvayutsyaTol")}</p>
        <div className="flex flex-wrap gap-2">
          <a href={`/api/data/export/${id}`} className="btn-primary min-h-[44px]" download>{t("clients.data.skachatZip")}</a>
          {ov.waivers > 0 && <a href={`/api/data/export/${id}?withoutHealth=1`} className="btn-ghost min-h-[44px]" download>{t("clients.data.skachatBezAnketZdorovya")}</a>}
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="pr-h">
        <h2 id="pr-h" className="h2">{t("clients.data.soglasiyaIIi")}</h2>
        {ov.consents.length > 0 && <ul className="card divide-y divide-line text-sm">{ov.consents.map((c) => (
          <li key={c.purpose} className="flex items-center justify-between gap-3 px-4 py-2.5"><span className="min-w-0">{PURPOSE_LABEL[c.purpose]}</span>
            <span className={c.status === "granted" ? "font-semibold text-ok-text" : "text-muted"}>{c.status === "granted" ? t("clients.data.dano") : c.status === "withdrawn" ? t("clients.data.otozvano") : t("clients.common.net")}{c.at ? ` · ${dm(c.at)}` : ""}</span></li>))}</ul>}
        <PrivacySwitches contactId={id} granted={granted} noAi={ov.noAi} />
      </section>

      <section className="space-y-3" aria-labelledby="del-h">
        <h2 id="del-h" className="h2">{t("clients.data.udalitIliObezlichit")}</h2>
        <p className="text-sm text-muted">{t("clients.data.probnyyProsmotrNichegoNe")}</p>
        {plan.alreadyErased ? null : (
          <div className="card overflow-x-auto"><table className="w-full min-w-[320px] text-sm"><thead><tr className="text-left text-xs text-muted"><th className="px-4 py-2 font-medium">{t("common.common.chto")}</th><th className="px-2 py-2 font-medium">{t("clients.data.skolko")}</th><th className="px-4 py-2 font-medium">{t("clients.data.chtoProizoydet")}</th></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((r) => { const a = ACTION[r.stays ? "pseudonymize" : r.action] ?? ACTION.keep; return (
              <tr key={r.key} className="align-top"><td className="px-4 py-2">{r.label}<div className="text-xs text-muted">{r.why}</div></td><td className="num px-2 py-2">{r.count}</td><td className={`px-4 py-2 font-semibold ${a.cls}`}>{a.word}</td></tr>); })}
              {rows.length === 0 && <tr><td colSpan={3} className="px-4 py-4 text-muted">{t("clients.data.dannyhDlyaUdaleniyaNet")}</td></tr>}</tbody></table></div>
        )}
        {plan.files.count > 0 && <p className="text-sm text-muted">{t("clients.data.faylovVHranilischeBudet", { count: plan.files.count })}</p>}
        <p className="text-sm"><b>{t("clients.data.kartochkaKlienta2")}</b> {plan.contactStays ? t("clients.data.ostanetsyaKakKlientK") : t("clients.data.budetUdalenaCelikom")}.</p>
        <details className="card p-4 text-sm"><summary className="min-h-[44px] cursor-pointer font-semibold">{t("clients.data.chtoVnePaneliI")}</summary><ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{OUTSIDE_NOTES.map((n) => <li key={n}>{n}</li>)}</ul></details>
        <ErasePanel contactId={id} blockers={plan.blockers.map((b) => ({ code: b.code, text: b.text }))} alreadyErased={plan.alreadyErased} pendingApproval={ov.pendingApproval} />
      </section>

      <section className="space-y-2" aria-labelledby="rq-h">
        <h2 id="rq-h" className="h2">{t("clients.data.zaprosyEtogoKlienta")}</h2>
        {ov.requests.length === 0 ? <p className="text-sm text-muted">{t("clients.data.zaprosovNetPismoIli")}<Link href="/settings/data/privacy#requests" className="font-semibold text-primary">{t("clients.data.zhurnalZaprosov")}</Link>{t("clients.data.srokDney")}</p>
          : <ul className="card divide-y divide-line text-sm">{ov.requests.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5"><b>{r.label}</b><span>{REQUEST_KIND_LABEL[r.kind as keyof typeof REQUEST_KIND_LABEL] ?? r.kind}</span><span className="text-muted">{STATUS[r.status] ?? r.status}</span><span className="ml-auto text-muted">{t("clients.data.srok", { dueAt: dm(r.dueAt) })}</span></li>)}</ul>}
      </section>
    </div>
  );
}
