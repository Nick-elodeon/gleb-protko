import { ContactPasses } from "@/components/passes";
import Link from "next/link";
import { notFound } from "next/navigation";
import clsx from "clsx";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { BIZ } from "@/lib/scope";
import { CHANNEL_LABEL, ORDER_STAGE_LABEL, ORDER_KIND_LABEL, stageLabel } from "@/lib/crm/constants";
import { ago, dm, hm } from "@/lib/time";
import { PageHeader, Avatar, BizChip, ChannelIcon, Money, Pill, Icon } from "@/components/ui";
import { ContactLink } from "@/components/ui/contact-link";
import { isUuid } from "@/lib/http";
import { getScope } from "@/lib/scope";
import { ContactEditor, TaskCheck } from "@/components/crm/forms";
import { ContextActions } from "@/components/inbox/thread";

export const dynamic = "force-dynamic";

const KIND_ICON: Record<string, string> = { message: "chat", deal: "deal", deal_stage: "deal", order: "order", order_stage: "order", visit: "drop", note: "note", campaign: "megaphone", task: "task", contact: "users", consent: "check" };

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!contact) notFound();
  const [acts, convs, deals, orders, bookings, tasks] = await Promise.all([
    db().select().from(schema.activities).where(eq(schema.activities.contactId, id)).orderBy(desc(schema.activities.createdAt)).limit(60),
    db().select().from(schema.conversations).where(eq(schema.conversations.contactId, id)).orderBy(desc(schema.conversations.lastMessageAt)),
    db().select().from(schema.deals).where(eq(schema.deals.contactId, id)).orderBy(desc(schema.deals.createdAt)),
    db().select().from(schema.orders).where(eq(schema.orders.contactId, id)).orderBy(desc(schema.orders.createdAt)),
    db().select().from(schema.bookings).where(eq(schema.bookings.contactId, id)).orderBy(desc(schema.bookings.startsAt)).limit(10),
    db().select().from(schema.tasks).where(and(eq(schema.tasks.contactId, id), eq(schema.tasks.done, false))).orderBy(asc(schema.tasks.dueAt)),
  ]);
  const now = new Date();
  const scope = await getScope();
  // The business of quick actions: the one selected in the scope switcher, else the client's first one (the form lets you switch).
  const primaryBiz = scope !== "all" && (contact.businesses.length === 0 || contact.businesses.includes(scope)) ? scope : contact.businesses[0] ?? "polar";
  return (
    <div className="mx-auto max-w-[1200px]">
      <PageHeader back={{ href: "/crm/contacts", label: "Контакты" }} title={contact.name}
        sub={<span className="flex flex-wrap items-center gap-2">{contact.businesses.map((b) => <BizChip key={b} biz={b} />)}<span>в базе с {dm(contact.createdAt)}{contact.source && `, пришёл из: ${CHANNEL_LABEL[contact.source]}`}</span></span>}
        actions={<Link href={convs[0] ? `/inbox/${convs[0].id}` : `/inbox/new?contact=${contact.id}`} className="btn-primary min-h-[44px]"><Icon name="chat" className="h-4 w-4" />{convs[0] ? "Написать" : "Записать обращение"}</Link>} />

      <div className="grid gap-6 lg:grid-cols-[280px_1fr_300px]">
        <aside className="space-y-5">
          <div className="card p-4">
            <div className="mb-4 flex items-center gap-3"><Avatar name={contact.name} size={48} /><div className="text-xs text-muted">Последняя активность {ago(contact.lastActivityAt, now)} назад</div></div>
            <dl className="space-y-2 text-sm">
              {contact.phone && <div><dt className="text-xs text-muted">Телефон</dt><dd className="flex flex-wrap gap-x-3"><ContactLink kind="tel" value={contact.phone} /><ContactLink kind="whatsapp" value={contact.phone} label="WhatsApp" /></dd></div>}
              {contact.email && <div><dt className="text-xs text-muted">Почта</dt><dd className="break-words"><ContactLink kind="mail" value={contact.email} /></dd></div>}
              {[["Instagram", contact.igUsername && `@${contact.igUsername}`], ["Telegram", contact.telegramUsername && `@${contact.telegramUsername}`], ["Язык", contact.language.toUpperCase()]]
                .filter(([, v]) => v).map(([k, v]) => <div key={k as string}><dt className="text-xs text-muted">{k}</dt><dd className="num break-words">{v}</dd></div>)}
              {contact.address && <div><dt className="text-xs text-muted">Адрес</dt><dd className="break-words"><ContactLink kind="map" value={contact.address} /></dd></div>}
            </dl>
            {(contact.visits > 0 || Number(contact.ltv) > 0) && (
              <div className="mt-4 grid grid-cols-2 gap-2 border-t border-line pt-4 text-sm">
                <div><div className="text-xs text-muted">Визитов в Polar</div><div className="num text-lg font-semibold">{contact.visits}</div></div>
                <div><div className="text-xs text-muted">Всего оплачено</div><div className="text-lg font-semibold"><Money value={contact.ltv} /></div></div>
              </div>
            )}
          </div>
          <div className="card p-4"><ContactEditor id={contact.id} note={contact.note} tags={contact.tags} consent={contact.consent as Record<string, string>}
            fields={{ name: contact.name, phone: contact.phone ?? "", email: contact.email ?? "", igUsername: contact.igUsername ?? "", address: contact.address ?? "", language: contact.language, businesses: contact.businesses }} /></div>
        </aside>

        <section>
          <h2 className="mb-3 text-lg font-semibold">История</h2>
          {acts.length === 0 ? <div className="card px-5 py-6 text-sm text-muted">Пока ничего не происходило.</div> : (
            <ol className="card divide-y divide-line">
              {acts.map((a) => (
                <li key={a.id} className={clsx("flex gap-3 px-4 py-3", a.business && `rail ${BIZ[a.business].rail}`)}>
                  <Icon name={KIND_ICON[a.kind] ?? "note"} className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1 text-sm">{a.text}<div className="text-xs text-muted">{dm(a.createdAt, true)}{a.actor !== "system" && `, ${a.actor}`}</div></div>
                </li>
              ))}
            </ol>
          )}
        </section>

        <aside className="space-y-6">
          {contact.businesses.includes("polar") && <><ContactPasses contactId={contact.id} contactName={contact.name} /><Link href={`/bookings/new?contact=${contact.id}`} className="btn-ghost min-h-[44px] w-full">Записать в Polar</Link></>}
          <div className="card p-4"><div className="mb-3 text-sm font-semibold">Действия</div><ContextActions contactId={contact.id} business={primaryBiz} businesses={contact.businesses.length ? contact.businesses : undefined} contactName={contact.name} /></div>

          {tasks.length > 0 && <div><h3 className="mb-2 text-sm font-semibold">Задачи</h3><div className="card divide-y divide-line">
            {tasks.map((t) => <TaskCheck key={t.id} id={t.id} done={t.done} title={t.title} sub={t.dueAt ? `до ${dm(t.dueAt, true)}` : undefined} overdue={!!t.dueAt && t.dueAt < now} />)}
          </div></div>}

          {convs.length > 0 && <div><h3 className="mb-2 text-sm font-semibold">Диалоги</h3><ul className="card divide-y divide-line">
            {convs.map((c) => <li key={c.id}><Link href={`/inbox/${c.id}`} className={clsx("row-link rail", BIZ[c.business].rail)}>
              <ChannelIcon channel={c.channel} className="h-4 w-4 text-muted" /><span className="min-w-0 flex-1 truncate text-sm">{c.lastPreview || CHANNEL_LABEL[c.channel]}</span><span className="num text-xs text-muted">{ago(c.lastMessageAt, now)}</span>
            </Link></li>)}
          </ul></div>}

          {deals.length > 0 && <div><h3 className="mb-2 text-sm font-semibold">Сделки</h3><ul className="card divide-y divide-line">
            {deals.map((d) => <li key={d.id}><Link href={`/crm/deals/${d.id}`} className={clsx("row-link rail", BIZ[d.business].rail)}>
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{d.title}</span><span className="text-xs text-muted">{d.status === "open" ? stageLabel(d.stage, d.business) : d.status === "won" ? "Выиграна" : "Проиграна"}</span></span>
              {Number(d.value) > 0 && <Money value={d.value} className="text-sm font-semibold" />}
            </Link></li>)}
          </ul></div>}

          {orders.length > 0 && <div><h3 className="mb-2 text-sm font-semibold">Заказы HomeStory</h3><ul className="card divide-y divide-line">
            {orders.map((o) => <li key={o.id}><Link href={`/orders/${o.id}`} className="row-link rail rail-homestory">
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium">№{o.number}, {ORDER_KIND_LABEL[o.kind].toLowerCase()}</span><span className="text-xs text-muted">{ORDER_STAGE_LABEL[o.stage]}</span></span>
              <Money value={o.total} className="text-sm font-semibold" />
            </Link></li>)}
          </ul></div>}

          {bookings.length > 0 && <div><h3 className="mb-2 text-sm font-semibold">Визиты в Polar</h3><ul className="card divide-y divide-line">
            {bookings.map((b) => <li key={b.id} className="flex items-center gap-3 px-4 py-2.5 text-sm rail rail-polar">
              <span className="num w-32 shrink-0 whitespace-nowrap text-muted">{dm(b.startsAt)}, {hm(b.startsAt)}</span><span className="flex-1 truncate">{b.serviceTitle}</span>
              <Pill tone={b.status === "attended" ? "ok" : b.status === "no_show" ? "bad" : b.status === "cancelled" ? "neutral" : "info"}>
                {b.status === "attended" ? "Был" : b.status === "no_show" ? "Не пришёл" : b.status === "cancelled" ? "Отмена" : "Записан"}
              </Pill>
            </li>)}
          </ul></div>}
        </aside>
      </div>
    </div>
  );
}
