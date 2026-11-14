import Link from "next/link";
import { notFound } from "next/navigation";
import { isUuid } from "@/lib/http";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { CHANNEL_LABEL, PIPELINES } from "@/lib/crm/constants";
import { dm } from "@/lib/time";
import { PageHeader, BizChip, Money, Avatar, Icon } from "@/components/ui";
import { DealStepper, DealOutcome, DealEdit } from "@/components/crm/deal-actions";
import { TaskCheck } from "@/components/crm/forms";
import { ContextActions } from "@/components/inbox/thread";

export const dynamic = "force-dynamic";

export default async function DealPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [deal] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!deal) notFound();
  const [[contact], acts, tasks, convs] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, deal.contactId)),
    db().select().from(schema.activities).where(and(eq(schema.activities.contactId, deal.contactId))).orderBy(desc(schema.activities.createdAt)).limit(30),
    db().select().from(schema.tasks).where(and(eq(schema.tasks.dealId, id), eq(schema.tasks.done, false))).orderBy(asc(schema.tasks.dueAt)),
    db().select().from(schema.conversations).where(and(eq(schema.conversations.contactId, deal.contactId), eq(schema.conversations.business, deal.business))).orderBy(desc(schema.conversations.lastMessageAt)).limit(1),
  ]);
  const [pk] = deal.stage.split(":");
  const pipe = PIPELINES.find((p) => p.key === pk) ?? PIPELINES.find((p) => p.business === deal.business)!;
  const now = new Date();
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader back={{ href: `/crm/deals?p=${pk}`, label: pipe.label }} title={deal.title}
        sub={<span className="flex flex-wrap items-center gap-2"><BizChip biz={deal.business} />создана {dm(deal.createdAt)}{deal.source && `, источник: ${CHANNEL_LABEL[deal.source]}`}{Number(deal.value) > 0 && <>, сумма <Money value={deal.value} className="font-semibold text-ink" /></>}</span>}
        actions={<DealOutcome id={deal.id} status={deal.status} business={deal.business} contactId={deal.contactId} />} />
      <div className="mb-3"><DealStepper id={deal.id} stages={pipe.stages.map((s) => ({ key: `${pk}:${s.key}`, label: s.label }))} current={deal.stage} status={deal.status} /></div>
      <DealEdit id={deal.id} title={deal.title} value={Number(deal.value)} />
      <div className="mb-5" />
      {deal.lostReason && <p className="mb-6 rounded-lg bg-bad/5 px-4 py-3 text-sm text-bad">Причина проигрыша: {deal.lostReason}</p>}
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <section>
          <h2 className="mb-3 text-lg font-semibold">История клиента</h2>
          <ol className="card divide-y divide-line">
            {acts.map((a) => <li key={a.id} className="px-4 py-3 text-sm">{a.text}<div className="text-xs text-muted">{dm(a.createdAt, true)}{a.actor !== "system" && `, ${a.actor}`}</div></li>)}
          </ol>
        </section>
        <aside className="space-y-6">
          <div className="card p-4">
            <Link href={`/crm/contacts/${contact.id}`} className="flex items-center gap-3 hover:text-primary"><Avatar name={contact.name} size={40} /><span><span className="block font-semibold">{contact.name}</span><span className="num text-xs text-muted">{contact.phone ?? contact.email}</span></span></Link>
            {convs[0] && <Link href={`/inbox/${convs[0].id}`} className="btn-ghost mt-3 w-full"><Icon name="chat" className="h-4 w-4" />Открыть переписку</Link>}
          </div>
          <div className="card p-4"><div className="mb-3 text-sm font-semibold">Следующий шаг</div><ContextActions contactId={contact.id} business={deal.business} contactName={contact.name} dealId={deal.id} /></div>
          {tasks.length > 0 && <div className="card divide-y divide-line">{tasks.map((t) => <TaskCheck key={t.id} id={t.id} done={t.done} title={t.title} sub={t.dueAt ? `до ${dm(t.dueAt, true)}` : undefined} overdue={!!t.dueAt && t.dueAt < now} />)}</div>}
        </aside>
      </div>
    </div>
  );
}
