/**
 * «Заявки» (Pipelines.dc.html, 16.12): вкладки услуг по бизнесам (HomeStory: Заказ, Химчистка; Polar: Запись, Абонемент,
 * Аренда купели; «Не заявка»), канбан по этапам услуги, чипы изделий у «Заказа», фильтр ответственного, просрочки и
 * «ИИ предложил · ждёт «Принять»». Каждая новая переписка сразу становится заявкой (lib/crm/leads).
 */
import Link from "next/link";
import clsx from "clsx";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { seesTotals } from "@/lib/auth/can";
import { PIPELINES } from "@/lib/crm/constants";
import { listServices, serviceName, kindsOfDeal, productKindLabel, PRODUCT_KINDS, SERVICES_WITH_KINDS } from "@/lib/crm/services";
import { PageHeader, Money } from "@/components/ui";
import { Board, type BoardCard } from "@/components/crm/board";
import { ago, dm } from "@/lib/time";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
const PER_STAGE = 60;

export default async function Leads({ searchParams }: { searchParams: Promise<{ s?: string; k?: string; o?: string; late?: string }> }) {
  const sp = await searchParams;
  const biz = scopeBiz(await getScope());
  const totals = seesTotals(await getSession());
  const ORDER = ["homestory", "polar"] as const; // как на макете: HomeStory, затем Polar
  const bizOrdered = ORDER.filter((b) => biz.includes(b));
  const services = (await listServices(biz, { withNotLead: true })).sort((a, b) => ORDER.indexOf(a.business) - ORDER.indexOf(b.business) || a.sort - b.sort);
  const leadSvcs = services.filter((s) => s.kind === "lead");
  const tabKey = (s: (typeof services)[number]) => `${s.business}:${s.key}`;
  const notLeadTab = "not_lead";
  const active = sp.s === notLeadTab ? null : leadSvcs.find((s) => tabKey(s) === sp.s) ?? leadSvcs[0] ?? null;
  const D = schema.deals, L = schema.inboxLeads;
  const pk = sql<string>`split_part(${D.stage}, ':', 1)`;
  const [openByPipe, notLeadCount, pendingCount, notLeadToday] = await Promise.all([
    biz.length ? db().select({ business: D.business, pk, n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${D.value}), 0)::text` }).from(D).where(and(inArray(D.business, biz), eq(D.status, "open"))).groupBy(D.business, pk) : [],
    biz.length ? db().select({ n: sql<number>`count(*)::int` }).from(L).where(and(inArray(L.business, biz), eq(L.status, "not_lead"))) : [{ n: 0 }],
    biz.length ? db().select({ n: sql<number>`count(*)::int` }).from(L).where(and(inArray(L.business, biz), eq(L.status, "pending"))) : [{ n: 0 }],
    biz.length ? db().select({ n: sql<number>`count(*)::int` }).from(L).where(and(inArray(L.business, biz), eq(L.status, "not_lead"), sql`${L.decidedAt} >= date_trunc('day', now() at time zone 'Europe/Riga') at time zone 'Europe/Riga'`)) : [{ n: 0 }],
  ]);
  const svcOpen = (s: (typeof services)[number]) => openByPipe.find((r) => r.business === s.business && r.pk === s.pipelineKey);
  const inWork = leadSvcs.reduce((a, s) => ({ n: a.n + (svcOpen(s)?.n ?? 0), sum: a.sum + Number(svcOpen(s)?.sum ?? 0) }), { n: 0, sum: 0 });

  const tabs = (
    <nav className="mb-4 flex flex-wrap items-end gap-x-5 gap-y-2 border-b border-line pb-2" aria-label={t("inbox.leads.tabs")}>
      {bizOrdered.map((b) => (
        <div key={b} className="flex flex-wrap items-center gap-1">
          <span className={clsx("mr-1 flex items-center gap-1.5 text-micro font-semibold text-muted")}><span className={clsx("h-2 w-2 rounded-full", BIZ[b].dot)} />{BIZ[b].short}</span>
          {leadSvcs.filter((s) => s.business === b).map((s) => (
            <Link key={tabKey(s)} href={`?s=${tabKey(s)}`} aria-current={active && tabKey(active) === tabKey(s) ? "page" : undefined}
              className={clsx("flex min-h-[40px] items-center gap-1.5 rounded-full px-3 text-small font-semibold", active && tabKey(active) === tabKey(s) ? "bg-ink text-white" : "text-ink hover:bg-stone-2")}>
              {serviceName(s)}<span className="num text-micro opacity-70">{svcOpen(s)?.n ?? 0}</span>
            </Link>
          ))}
        </div>
      ))}
      <Link href={`?s=${notLeadTab}`} aria-current={!active ? "page" : undefined} className={clsx("ml-auto flex min-h-[40px] items-center gap-1.5 rounded-full px-3 text-small font-semibold", !active ? "bg-ink text-white" : "text-muted hover:bg-stone-2")}>
        {t("inbox.leads.notLead")}<span className="num text-micro opacity-70">{notLeadCount[0]?.n ?? 0}</span>
      </Link>
    </nav>
  );
  const header = (
    <PageHeader title={t("inbox.leads.title")} sub={totals ? <>{t("inbox.leads.inWork", { n: inWork.n })} · ≈ <Money short value={inWork.sum} /></> : t("inbox.leads.inWork", { n: inWork.n })} />
  );
  const banner = (
    <p className="mb-4 rounded-xl bg-primary/[0.06] px-4 py-3 text-small">
      {t("inbox.leads.banner")} <b>{t("inbox.leads.pending", { n: pendingCount[0]?.n ?? 0 })}</b>{(notLeadToday[0]?.n ?? 0) > 0 && <>, {t("inbox.leads.notLeadToday", { n: notLeadToday[0]?.n ?? 0 })}</>}.{" "}
      {(pendingCount[0]?.n ?? 0) > 0 && <Link href="/inbox?view=new" className="font-semibold text-primary hover:underline">{t("inbox.leads.review")}</Link>}
    </p>
  );

  if (!active) {
    // «Не заявка»: закрытые одним нажатием (поставщик, спам), последние 100
    const rows = biz.length ? await db().select({ d: D, l: L, name: schema.contacts.name }).from(L).innerJoin(D, eq(D.id, L.dealId)).innerJoin(schema.contacts, eq(schema.contacts.id, L.contactId))
      .where(and(inArray(L.business, biz), eq(L.status, "not_lead"))).orderBy(desc(L.decidedAt)).limit(100) : [];
    return (
      <div>
        {header}{tabs}{banner}
        {rows.length === 0 ? <p className="text-sm text-muted">{t("inbox.leads.emptyNotLead")}</p> : (
          <ul className="card divide-y divide-line">{rows.map(({ d, l, name }) => (
            <li key={d.id}><Link href={l.conversationId ? `/inbox/${l.conversationId}` : `/crm/deals/${d.id}`} className="flex items-baseline gap-3 px-4 py-2.5 text-sm hover:text-primary">
              <span className={clsx("h-2 w-2 shrink-0 rounded-full", BIZ[d.business].dot)} />
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{name || d.title}</span><span className="block truncate text-xs text-muted">{l.notLeadReason}</span></span>
              <span className="shrink-0 text-xs text-muted">{l.decidedAt ? dm(l.decidedAt) : ""}</span>
            </Link></li>))}</ul>
        )}
      </div>
    );
  }

  const pipe = PIPELINES.find((p) => p.business === active.business && p.key === active.pipelineKey);
  const withKinds = SERVICES_WITH_KINDS.has(tabKey(active));
  const kind = withKinds && sp.k && (PRODUCT_KINDS as readonly string[]).includes(sp.k) ? sp.k : null;
  const conds = [eq(D.business, active.business), like(D.stage, `${active.pipelineKey}:%`), eq(D.status, "open")];
  if (sp.o) conds.push(sp.o === "none" ? sql`${D.ownerId} is null` : eq(D.ownerId, sp.o));
  if (kind) conds.push(sql`${D.custom} -> 'product_kinds' -> 'value' ? ${kind}`);
  const ids = await db().execute(sql`select id from (select ${D.id} as id, row_number() over (partition by ${D.stage} order by ${D.stageChangedAt} desc) as rn from ${D} where ${and(...conds)}) x where rn <= ${PER_STAGE}`) as unknown as { id: string }[];
  const rows = ids.length ? await db().select({ d: D, name: schema.contacts.name }).from(D).innerJoin(schema.contacts, eq(schema.contacts.id, D.contactId)).where(inArray(D.id, ids.map((r) => r.id))) : [];
  const dealIds = rows.map((r) => r.d.id);
  const leads = dealIds.length ? await db().select().from(L).where(inArray(L.dealId, dealIds)) : [];
  const convIds = leads.map((l) => l.conversationId).filter((x): x is string => Boolean(x));
  const convs = convIds.length ? await db().select({ id: schema.conversations.id, slaDueAt: schema.conversations.slaDueAt, lastMessageAt: schema.conversations.lastMessageAt, status: schema.conversations.status }).from(schema.conversations).where(inArray(schema.conversations.id, convIds)) : [];
  const users = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.active, true));
  const now = new Date();
  const cards: BoardCard[] = rows.map(({ d, name }) => {
    const st = pipe?.stages.find((s) => `${pipe.key}:${s.key}` === d.stage);
    const days = Math.floor((now.getTime() - d.stageChangedAt.getTime()) / 86_400_000);
    const lead = leads.find((l) => l.dealId === d.id);
    const conv = convs.find((c) => c.id === lead?.conversationId);
    const noAnswer = conv && conv.status !== "closed" && conv.slaDueAt && conv.slaDueAt < now ? t("inbox.leads.noAnswer", { ago: ago(conv.lastMessageAt, now) }) : undefined;
    const late = (!!st?.slaDays && days > st.slaDays) || Boolean(noAnswer);
    return {
      id: d.id, title: name || d.title, sub: d.title, value: Number(d.value), days, late, stage: d.stage, href: lead?.conversationId ? `/inbox/${lead.conversationId}` : `/crm/deals/${d.id}`,
      biz: d.business, chips: [...new Set<string>([...kindsOfDeal(d.custom), ...(lead?.status === "pending" ? lead.productKinds : [])])].map(productKindLabel),
      owner: users.find((u) => u.id === (d.ownerId ?? (lead?.status === "pending" ? lead.suggestedOwnerId : null)))?.name ?? null,
      ai: lead?.status === "pending" ? t("inbox.leads.aiPending") : undefined, alert: noAnswer,
    };
  });
  const lateCount = cards.filter((c) => c.late).length;
  const shown = sp.late ? cards.filter((c) => c.late) : cards;
  const byStage = await db().select({ stage: D.stage, n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${D.value}), 0)::text` }).from(D).where(and(...conds)).groupBy(D.stage);
  const columns = (pipe?.stages ?? []).map((s) => {
    const a = byStage.find((r) => r.stage === `${pipe!.key}:${s.key}`);
    return { key: `${pipe!.key}:${s.key}`, label: s.label, count: sp.late ? shown.filter((c) => c.stage === `${pipe!.key}:${s.key}`).length : a?.n ?? 0, sum: totals ? Number(a?.sum ?? 0) : 0 };
  });
  const closed = await db().select({ status: D.status, n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${D.value}), 0)::text` }).from(D)
    .where(and(eq(D.business, active.business), like(D.stage, `${active.pipelineKey}:%`), sql`${D.status} <> 'open'`, sql`${D.closedAt} >= date_trunc('month', now())`, sql`not exists (select 1 from ${L} where ${L.dealId} = ${D.id} and ${L.status} = 'not_lead')`)).groupBy(D.status);
  const q = (extra: Record<string, string | null>) => {
    const p = new URLSearchParams({ s: tabKey(active), ...(kind ? { k: kind } : {}), ...(sp.o ? { o: sp.o } : {}), ...(sp.late ? { late: "1" } : {}) });
    for (const [k, v] of Object.entries(extra)) { if (v === null) p.delete(k); else p.set(k, v); }
    return `?${p.toString()}`;
  };
  const chip = (on: boolean) => clsx("flex min-h-[36px] items-center rounded-full border px-3 text-small font-semibold", on ? "border-ink bg-ink text-white" : "border-line text-ink hover:bg-stone");
  return (
    <div>
      {header}{tabs}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {withKinds && <>
          <Link href={q({ k: null })} className={chip(!kind)}>{t("inbox.leads.allKinds")}</Link>
          {PRODUCT_KINDS.map((k) => <Link key={k} href={q({ k })} className={chip(kind === k)}>{productKindLabel(k)}</Link>)}
        </>}
        <details className="relative">
          <summary className={clsx(chip(Boolean(sp.o)), "cursor-pointer list-none")}>{t("inbox.leads.owner")}: {sp.o ? (sp.o === "none" ? t("inbox.lead.noOwner") : users.find((u) => u.id === sp.o)?.name ?? "—") : t("inbox.leads.ownerAll")} ▾</summary>
          <div className="absolute z-20 mt-1 w-56 rounded-xl border border-line bg-white py-1 shadow-pop">
            <Link href={q({ o: null })} className="flex min-h-[40px] items-center px-3 text-sm hover:bg-stone">{t("inbox.leads.ownerAll")}</Link>
            <Link href={q({ o: "none" })} className="flex min-h-[40px] items-center px-3 text-sm hover:bg-stone">{t("inbox.lead.noOwner")}</Link>
            {users.map((u) => <Link key={u.id} href={q({ o: u.id })} className="flex min-h-[40px] items-center px-3 text-sm hover:bg-stone">{u.name}</Link>)}
          </div>
        </details>
        {lateCount > 0 && <Link href={q({ late: sp.late ? null : "1" })} className={clsx(chip(Boolean(sp.late)), !sp.late && "border-bad/30 text-bad-text")} data-late-filter>{t("inbox.leads.late", { n: lateCount })}</Link>}
      </div>
      {banner}
      <Board columns={columns} cards={shown} moveBase="/api/deals/" />
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        {(["won", "lost"] as const).map((st) => {
          const a = closed.find((r) => r.status === st);
          return (
            <Link key={st} href={`/crm/deals?p=${active.pipelineKey}&view=list`} className="card flex items-baseline gap-2 px-4 py-3 text-sm hover:border-ink/20">
              <span className="font-semibold">{st === "won" ? t("inbox.leads.won") : t("inbox.leads.lost")}</span>
              <span className={clsx("num", st === "won" ? "text-ok-text" : "text-bad-text")}>{a?.n ?? 0}</span>
              {totals && st === "won" && Number(a?.sum ?? 0) > 0 && <span className="ml-auto text-muted">{t("inbox.leads.thisMonth")} <Money value={Number(a!.sum)} /></span>}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
