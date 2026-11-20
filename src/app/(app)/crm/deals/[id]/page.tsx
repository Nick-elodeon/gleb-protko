import Link from "next/link";
import { notFound } from "next/navigation";
import { isUuid } from "@/lib/http";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { CHANNEL_LABEL, ORDER_STAGE_LABEL, PIPELINES } from "@/lib/crm/constants";
import { QUOTE_STATUS_LABEL } from "@/lib/quote";
import { fmtMoney, toCents } from "@/lib/money";
import { dm } from "@/lib/time";
import { BizChip, Money, Avatar, Icon, Pill } from "@/components/ui";
import { StatusPill } from "@/components/ui/status-pill";
import { DealStepper, DealOutcome } from "@/components/crm/deal-actions";
import { DealProps } from "@/components/crm/deal-card";
import { TaskCheck } from "@/components/crm/forms";
import { ContextActions } from "@/components/inbox/thread";
import { EntityHeader, HeaderChip, EntityChip, EntityTabs, NextStep, type NextStepAction } from "@/components/entity";
import { pickTab } from "@/components/entity/tab-key";
import { EntityActivity, EntityFiles } from "@/components/activity";

export const dynamic = "force-dynamic";
const TABS = ["overview", "quotes", "files", "activity"] as const;
const DAY = 86_400_000;

export default async function DealPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!isUuid(id)) notFound();
  const [deal] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!deal) notFound();
  const [[contact], acts, tasks, convs, orders, session, users] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, deal.contactId)),
    db().select().from(schema.activities).where(and(eq(schema.activities.contactId, deal.contactId))).orderBy(desc(schema.activities.createdAt)).limit(30),
    db().select().from(schema.tasks).where(and(eq(schema.tasks.dealId, id), eq(schema.tasks.done, false))).orderBy(asc(schema.tasks.dueAt)),
    db().select().from(schema.conversations).where(and(eq(schema.conversations.contactId, deal.contactId), eq(schema.conversations.business, deal.business))).orderBy(desc(schema.conversations.lastMessageAt)).limit(1),
    db().select().from(schema.orders).where(eq(schema.orders.dealId, id)).orderBy(desc(schema.orders.createdAt)),
    getSession(),
    db().select({ id: schema.users.id, name: schema.users.name, active: schema.users.active }).from(schema.users),
  ]);
  const quotes = await db().select().from(schema.quotes).where(orders.length ? or(eq(schema.quotes.dealId, id), inArray(schema.quotes.orderId, orders.map((o) => o.id))) : eq(schema.quotes.dealId, id)).orderBy(desc(schema.quotes.createdAt));
  const [pk, sk] = deal.stage.split(":");
  const pipe = PIPELINES.find((p) => p.key === pk) ?? PIPELINES.find((p) => p.business === deal.business)!;
  const stageDef = pipe.stages.find((s) => s.key === sk);
  const now = new Date();
  const tab = pickTab(sp.tab, TABS);
  const canEdit = !!session && session.role !== "viewer";
  const inbox = convs[0] ? `/inbox/${convs[0].id}` : `/inbox/new?contact=${deal.contactId}`;
  const daysInStage = Math.floor((now.getTime() - deal.stageChangedAt.getTime()) / DAY);
  const stale = deal.status === "open" && !!stageDef?.slaDays && daysInStage > stageDef.slaDays;
  const order = orders[0];
  const hs = deal.business === "homestory";
  const newOrder = `/orders/new?contact=${deal.contactId}&deal=${deal.id}`;
  const owner = deal.ownerId ? users.find((u) => u.id === deal.ownerId)?.name ?? null : null;

  // «Что дальше» сделки — детерминированно по статусу, бизнесу и связанному заказу.
  let situation: string, primary: NextStepAction | undefined;
  const others: NextStepAction[] = [{ label: "Написать клиенту", href: inbox }];
  if (deal.status === "lost") { situation = `Сделка проиграна${deal.lostReason ? `: ${deal.lostReason}` : ""}.`; }
  else if (deal.status === "won") {
    situation = hs ? (order ? `Сделка выиграна, заказ №${order.number}: ${ORDER_STAGE_LABEL[order.stage]}.` : "Сделка выиграна, заказа ещё нет.") : "Сделка выиграна.";
    primary = hs ? (order ? { label: `Открыть заказ №${order.number}`, href: `/orders/${order.id}` } : { label: "Создать заказ", href: newOrder }) : undefined;
  } else if (hs) {
    if (order) { situation = `Есть заказ №${order.number}: ${ORDER_STAGE_LABEL[order.stage]}.`; primary = { label: `Открыть заказ №${order.number}`, href: `/orders/${order.id}` }; }
    else { situation = `${stageDef?.label ?? "Этап"}: заказа с замером ещё нет.`; primary = { label: "Создать заказ / замер", href: newOrder }; }
  } else {
    situation = `${stageDef?.label ?? "Этап"}${deal.expectedAt ? `, следующий шаг ${dm(deal.expectedAt)}` : ""}.`;
    primary = sk === "interest" || sk === "first_booked" ? { label: "Записать на визит", href: `/bookings/new?contact=${deal.contactId}` } : { label: "Написать клиенту", href: inbox };
    if (primary.href === inbox) others.shift();
  }
  if (stale) situation += ` В этапе ${daysInStage} дн. (норма ${stageDef!.slaDays}).`;
  if (hs && deal.status === "open" && order) others.push({ label: "Ещё один заказ", href: newOrder });

  return (
    <div className="page-wide">
      <EntityHeader back={{ href: `/crm/deals?p=${pk}`, label: pipe.label }} title={deal.title}
        status={<StatusPill tone={deal.status === "won" ? "done" : deal.status === "lost" ? "problem" : stale ? "waiting" : "progress"}>{deal.status === "won" ? "Выиграна" : deal.status === "lost" ? "Проиграна" : stageDef?.label ?? deal.stage}</StatusPill>}
        meta={<>
          <BizChip biz={deal.business} />
          {Number(deal.value) > 0 && <HeaderChip title="Сумма">{fmtMoney(toCents(deal.value))}</HeaderChip>}
          {owner && <HeaderChip title="Ответственный">@{owner}</HeaderChip>}
          {deal.status === "open" && <HeaderChip tone={stale ? "warn" : undefined} title="Дней в этапе">{daysInStage} дн. в этапе</HeaderChip>}
          <span>создана {dm(deal.createdAt)}{deal.source && `, источник: ${CHANNEL_LABEL[deal.source]}`}</span>
        </>}
        actions={canEdit ? <DealOutcome id={deal.id} status={deal.status} business={deal.business} contactId={deal.contactId} quiet /> : undefined} />
      <div className="mb-4"><DealStepper id={deal.id} stages={pipe.stages.map((s) => ({ key: `${pk}:${s.key}`, label: s.label }))} current={deal.stage} status={deal.status} /></div>

      <EntityTabs active={tab} tabs={[{ key: "overview", label: "Обзор" }, { key: "quotes", label: "КП", count: quotes.length }, { key: "files", label: "Файлы" }, { key: "activity", label: "Активность" }]} />

      {tab === "overview" && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            <NextStep situation={situation} primary={primary} others={others} why={stale ? "Сделка дольше нормы в этапе — клиент может остыть." : undefined} />
            {deal.lostReason && deal.status === "lost" && <p className="rounded-lg bg-bad/5 px-4 py-3 text-sm text-bad-text">Причина проигрыша: {deal.lostReason}</p>}
            <section className="card p-4" aria-labelledby="key-h">
              <h2 id="key-h" className="h2 mb-2">Ключевое</h2>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <div><dt className="text-xs text-muted">Сумма</dt><dd className="font-semibold"><Money value={deal.value} /></dd></div>
                <div><dt className="text-xs text-muted">Этап</dt><dd className="font-semibold">{stageDef?.label ?? deal.stage}</dd></div>
                <div><dt className="text-xs text-muted">Заказы</dt><dd className="font-semibold">{orders.length || "—"}</dd></div>
                <div><dt className="text-xs text-muted">Источник</dt><dd className="font-semibold">{deal.source ? CHANNEL_LABEL[deal.source] : "—"}{deal.campaign ? <span className="block text-xs font-normal text-muted">{deal.campaign}</span> : null}</dd></div>
              </dl>
            </section>
            <section className="card p-4" aria-labelledby="act-h">
              <div className="mb-2 flex items-center justify-between"><h2 id="act-h" className="h2">Последняя активность</h2><Link href="?tab=activity" className="text-sm font-semibold text-primary">Вся активность</Link></div>
              <EntityActivity type="deal" id={deal.id} compact />
            </section>
          </div>
          <aside className="min-w-0 space-y-4">
            <div className="card p-4">
              <Link href={`/crm/contacts/${contact.id}`} className="flex items-center gap-3 hover:text-primary"><Avatar name={contact.name} size={40} /><span className="min-w-0"><span className="block truncate font-semibold">{contact.name}</span><span className="num text-xs text-muted">{contact.phone ?? contact.email}</span></span></Link>
              {convs[0] && <Link href={`/inbox/${convs[0].id}`} className="btn-ghost mt-3 w-full"><Icon name="chat" className="h-4 w-4" />Открыть переписку</Link>}
            </div>
            <div className="card p-4">
              <DealProps id={deal.id} title={deal.title} valueCents={toCents(deal.value)} expectedAt={deal.expectedAt?.toISOString() ?? null} source={deal.source ? CHANNEL_LABEL[deal.source] : null} owner={owner} ownerId={deal.ownerId} people={users.filter((u) => u.active || u.id === deal.ownerId).map((u) => ({ value: u.id, label: u.name }))} stage={stageDef?.label ?? deal.stage} canEdit={canEdit && deal.status === "open"} />
              <div className="mt-3 border-t border-line pt-3">
                <h3 className="mb-1.5 text-label font-semibold uppercase tracking-wide text-muted">Связано</h3>
                <div className="flex flex-wrap gap-1.5">
                  <EntityChip type="contact" id={contact.id} label={contact.name} />
                  {orders.map((o) => <EntityChip key={o.id} type="order" id={o.id} label={`Заказ №${o.number}`} />)}
                  {convs[0] && <EntityChip type="conversation" id={convs[0].id} label="Диалог" />}
                </div>
              </div>
            </div>
            <div className="card p-4"><div className="mb-3 text-sm font-semibold">Задача или действие</div><ContextActions contactId={contact.id} business={deal.business} contactName={contact.name} dealId={deal.id} /></div>
            {tasks.length > 0 && <div className="card divide-y divide-line">{tasks.map((t) => <TaskCheck key={t.id} id={t.id} done={t.done} title={t.title} sub={t.dueAt ? `до ${dm(t.dueAt, true)}` : undefined} overdue={!!t.dueAt && t.dueAt < now} />)}</div>}
          </aside>
        </div>
      )}

      {tab === "quotes" && (
        <section className="max-w-3xl">
          {quotes.length === 0 ? (
            <div className="card px-4 py-5 text-sm text-muted">КП ещё нет. {hs ? (order ? <>КП собирается в заказе: <Link className="font-semibold text-primary" href={`/orders/${order.id}?tab=payment`}>заказ №{order.number}</Link>.</> : <>Сначала <Link className="font-semibold text-primary" href={newOrder}>создайте заказ с замером</Link>.</>) : "Для этой воронки КП не используются."}</div>
          ) : (
            <ul className="card divide-y divide-line">
              {quotes.map((q) => (
                <li key={q.id}><Link href={q.orderId ? `/orders/${q.orderId}/quote` : `/orders?quote=${q.id}`} className="row-link">
                  <span className="num font-semibold">v{q.version}</span><span className="min-w-0 flex-1 truncate text-sm">№{q.number}{q.sentAt ? ` · отправлено ${dm(q.sentAt)}` : ""}</span>
                  <Pill tone={q.status === "accepted" ? "ok" : q.status === "declined" ? "bad" : q.status === "sent" ? "info" : "neutral"}>{QUOTE_STATUS_LABEL[q.status]}</Pill>
                </Link></li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "files" && <EntityFiles type="deal" id={deal.id} />}

      {tab === "activity" && (
        <div className="space-y-6">
          <EntityActivity type="deal" id={deal.id} />
          <section>
            <h3 className="mb-2 text-sm font-semibold">История клиента</h3>
            <ol className="card divide-y divide-line">
              {acts.length === 0 && <li className="px-4 py-3 text-sm text-muted">Пока пусто.</li>}
              {acts.map((a) => <li key={a.id} className="px-4 py-3 text-sm">{a.text}<div className="text-xs text-muted">{dm(a.createdAt, true)}{a.actor !== "system" && `, ${a.actor}`}</div></li>)}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}
