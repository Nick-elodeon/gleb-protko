import Link from "next/link";
import { redirect } from "next/navigation";
import { showSpecialist } from "@/lib/ads/specialist";
import clsx from "clsx";
import { desc, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { ensureDefaultAutomations } from "@/lib/crm/automations";
import { dm } from "@/lib/time";
import { PageHeader, Tabs, Pill, Icon } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { AutomationRow, TemplateForm, TemplateItem, CampaignActions } from "@/components/campaigns/forms";

export const dynamic = "force-dynamic";
const STATUS = { draft: ["Черновик", "neutral"], scheduled: ["Запланирована", "neutral"], sending: ["Отправляется", "neutral"], sent: ["Отправлена", "ok"], failed: ["Ошибка", "bad"], prepared: ["Подготовлена вручную", "neutral"] } as const;

export default async function Campaigns({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const session = await getSession();
  // `ui.owner_v2`: рассылки без внутренних вкладок. «Автосообщения» живут в «Что сделал ИИ → Без моего Да», «Шаблоны» — в Настройках.
  const specialist = session ? await showSpecialist(session) : true;
  if (!specialist && sp.tab === "automations") redirect("/autopilot?tab=limits");
  if (!specialist && sp.tab === "templates") redirect("/settings/templates");
  const tab = sp.tab ?? "broadcasts";
  const scope = await getScope();
  const biz = scopeBiz(scope);
  await ensureDefaultAutomations();
  const [camps, autos, tpls] = await Promise.all([
    db().select().from(schema.campaigns).where(inArray(schema.campaigns.business, biz)).orderBy(desc(schema.campaigns.createdAt)).limit(100),
    db().select().from(schema.automations).where(inArray(schema.automations.business, biz)),
    db().select().from(schema.replyTemplates).where(inArray(schema.replyTemplates.business, biz)),
  ]);
  return (
    <div className="mx-auto max-w-[1000px]">
      <PageHeader title="Рассылки" sub={specialist ? "Разовые рассылки по базе, автосообщения и шаблоны ответов" : "Разовые рассылки по базе клиентов"}
        actions={<Link href="/campaigns/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />Рассылка</Link>} />
      {specialist && <Tabs active={`?tab=${tab}`} items={[{ href: "?tab=broadcasts", label: "Рассылки", count: camps.length }, { href: "?tab=automations", label: "Автосообщения", count: autos.filter((a) => a.enabled).length }, { href: "?tab=templates", label: "Шаблоны ответов", count: tpls.length }]} />}
      {tab === "broadcasts" && (camps.length === 0 ? (
        <div className="card p-6">
          <h2 className="h2">Рассылок ещё не было</h2>
          <p className="sub mt-1 mb-4">Начните с готового сценария:</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Link href="/campaigns/new?preset=winback" className="rounded-xl border border-line p-4 hover:border-polar/40 rail rail-polar"><div className="font-semibold">Вернуть гостей Polar</div><div className="text-sm text-muted">Были 2+ раза, не приходили 30 дней</div></Link>
            <Link href="/campaigns/new?preset=cleaning" className="rounded-xl border border-line p-4 hover:border-home/40 rail rail-homestory"><div className="font-semibold">Сезонная химчистка</div><div className="text-sm text-muted">Клиенты HomeStory, которые уже чистили шторы</div></Link>
          </div>
        </div>
      ) : (
        <ul className="card divide-y divide-line">
          {camps.map((c) => { const [l, t] = STATUS[c.status]; return (
            <li key={c.id} className={clsx("flex flex-wrap items-center gap-x-3 px-4 py-2 rail", BIZ[c.business].rail)}>
              <Link href={`/campaigns/${c.id}`} className="min-w-0 flex-1 py-1 hover:text-primary"><div className="text-sm font-semibold">{c.name}</div><div className="text-xs text-muted">{CHANNEL_LABEL[c.channel]}, {c.sentAt ? `отправлена ${dm(c.sentAt, true)}` : c.scheduledAt && c.status === "scheduled" ? `запланирована на ${dm(c.scheduledAt, true)}` : `создана ${dm(c.createdAt)}`}</div></Link>
              <div className="num text-sm text-muted">{c.status === "sent" || c.status === "sending" ? `${c.stats.delivered}/${c.stats.recipients} доставлено` : `${c.stats.recipients} получателей`}</div>
              <Pill tone={t}>{l}</Pill>
              <CampaignActions id={c.id} status={c.status} isOwner={session?.role === "owner"} />
            </li>); })}
        </ul>
      ))}
      {tab === "automations" && (
        <>
          <ul className="card divide-y divide-line">{autos.map((a) => <AutomationRow key={a.id} a={a} />)}</ul>
          <p className="mt-3 text-sm text-muted">Автосообщения уходят с 09:00 до 20:00 по Риге, по одному на визит или заказ.</p>
        </>
      )}
      {tab === "templates" && (
        <div className="space-y-4">
          <TemplateForm scope={scope} />
          <ul className="card divide-y divide-line">{tpls.map((t) => <TemplateItem key={t.id} t={t} />)}</ul>
        </div>
      )}
    </div>
  );
}
