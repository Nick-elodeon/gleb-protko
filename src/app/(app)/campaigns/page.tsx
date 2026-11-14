import Link from "next/link";
import clsx from "clsx";
import { desc, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { ensureDefaultAutomations } from "@/lib/crm/automations";
import { dm } from "@/lib/time";
import { PageHeader, Tabs, Pill, Icon } from "@/components/ui";
import { AutomationRow, TemplateForm } from "@/components/campaigns/forms";

export const dynamic = "force-dynamic";
const STATUS = { draft: ["Черновик", "neutral"], scheduled: ["Запланирована", "info"], sending: ["Отправляется", "info"], sent: ["Отправлена", "ok"], failed: ["Ошибка", "bad"], prepared: ["Подготовлена вручную", "info"] } as const;

export default async function Campaigns({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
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
      <PageHeader title="Рассылки" sub="Разовые рассылки по базе, автосообщения и шаблоны ответов"
        actions={<Link href="/campaigns/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />Рассылка</Link>} />
      <Tabs active={`?tab=${tab}`} items={[{ href: "?tab=broadcasts", label: "Рассылки", count: camps.length }, { href: "?tab=automations", label: "Автосообщения", count: autos.filter((a) => a.enabled).length }, { href: "?tab=templates", label: "Шаблоны ответов", count: tpls.length }]} />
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
            <li key={c.id} className={clsx("flex flex-wrap items-center gap-3 px-4 py-3 rail", BIZ[c.business].rail)}>
              <div className="min-w-0 flex-1"><div className="text-sm font-semibold">{c.name}</div><div className="text-xs text-muted">{CHANNEL_LABEL[c.channel]}, {c.sentAt ? `отправлена ${dm(c.sentAt, true)}` : `создана ${dm(c.createdAt)}`}</div></div>
              <div className="num text-sm text-muted">{c.stats.delivered}/{c.stats.recipients} доставлено</div>
              <Pill tone={t}>{l}</Pill>
            </li>); })}
        </ul>
      ))}
      {tab === "automations" && (
        <>
          <ul className="card divide-y divide-line">{autos.map((a) => <AutomationRow key={a.id} a={a} />)}</ul>
          <p className="mt-3 text-sm text-muted">Автосообщения уходят с 09:00 до 20:00 по Риге, каждое один раз на визит или заказ. Сообщения о смене этапа заказа отправляются при переносе карточки, с предпросмотром.</p>
        </>
      )}
      {tab === "templates" && (
        <div className="space-y-4">
          <TemplateForm scope={scope} />
          <ul className="card divide-y divide-line">{tpls.map((t) => (
            <li key={t.id} className={clsx("px-4 py-3 rail", BIZ[t.business].rail)}><div className="text-sm font-semibold">{t.title}</div><div className="whitespace-pre-line text-sm text-muted">{t.text}</div></li>
          ))}</ul>
        </div>
      )}
    </div>
  );
}
