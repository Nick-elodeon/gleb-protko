import { redirect } from "next/navigation";
import Link from "next/link";
import clsx from "clsx";
import { and, desc, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { agenda, attention, kpis, atRisk, openOrdersByStage, latestConversations, overdueTasks } from "@/lib/overview";
import { getAssets } from "@/lib/assets";
import { fmt } from "@/lib/format";
import { hm, ago, dm } from "@/lib/time";
import { Icon, BizDot, ChannelIcon, Money, Avatar } from "@/components/ui";
import { CommandBar } from "@/components/command-bar";
import { NotConnected } from "@/components/ui/not-connected";
import { env } from "@/lib/env";
import { fmtMoney } from "@/lib/money";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

function greeting(d: Date) {
  const h = Number(fmt(d, "H"));
  return h < 5 ? "Доброй ночи" : h < 12 ? "Доброе утро" : h < 18 ? "Добрый день" : "Добрый вечер";
}

const lateBy = (due: Date, now: Date) => {
  const m = Math.max(1, Math.round((now.getTime() - due.getTime()) / 60_000));
  return m < 60 ? `${m} мин` : m < 48 * 60 ? `${Math.round(m / 60)} ч` : `${Math.round(m / 1440)} дн`;
};
const lower = (l: string) => (l === "КП" ? l : l.toLowerCase());
const KIND_ICON = { visit: "drop", measure: "pin", pickup: "order", delivery: "order", task: "task" } as const;

export default async function Overview() {
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  // This «Сегодня» is the owner's/manager's view (revenue, all clients, inbox). Until the per-job «Сегодня» of wave 2C,
  // staff start on their own work instead of seeing business-wide money and client data (D-42).
  if (session?.role === "staff") redirect(session.job === "smm" ? "/content" : "/tasks?view=mine");
  const biz = scopeBiz(scope);
  const now = new Date();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000);
  const [att, today, k, risk, stages, convs, pending, overdue] = await Promise.all([
    attention(biz), agenda(biz), kpis(biz, monthAgo, now),
    biz.includes("polar") ? atRisk(5) : Promise.resolve([]),
    biz.includes("homestory") ? openOrdersByStage() : Promise.resolve([]),
    latestConversations(biz, 5),
    db().select().from(schema.posts).where(and(inArray(schema.posts.status, ["pending_approval", "ready"]), inArray(schema.posts.business, biz))).orderBy(desc(schema.posts.updatedAt)).limit(4),
    overdueTasks(biz),
  ]);
  const previews = new Map((await getAssets(pending.map((p) => p.outputAssetIds[0]).filter(Boolean))).map((a) => [a.id, a]));

  const actions = [
    { n: att.unanswered, label: "ждут ответа", href: "/inbox", tone: att.slaBreached > 0 ? "bad" : "ink", hint: att.slaBreached ? `${att.slaBreached} дольше 15 минут` : "в инбоксе" },
    { n: att.overdue, label: "просрочено", href: "/tasks?view=overdue", tone: att.overdue ? "bad" : "ink", hint: "задач" },
    { n: att.approvals, label: "на согласовании", href: "/content/approvals", tone: "ink", hint: "постов и сторис" },
    { n: att.newLeads, label: "новых сделок", href: "/crm/deals", tone: "ink", hint: "за 7 дней" },
    ...(biz.includes("homestory") ? [{ n: att.stuckOrders, label: "заказов застряли", href: "/orders", tone: att.stuckOrders ? "warn" : "ink", hint: "больше 7 дней на этапе" }] : []),
  ];
  const debtTile = biz.includes("homestory") && att.debtOrders > 0 ? { text: fmtMoney(att.debtCents), orders: att.debtOrders, late: att.debtLateCents } : null;
  const upcoming = today.filter((t) => t.at >= now);
  const past = today.filter((t) => t.at < now);
  const jarvisReady = !!env().ANTHROPIC_API_KEY;

  const rows: { label: string; get: (b: Business) => React.ReactNode }[] = [
    { label: "Получено за 30 дней", get: (b) => <Money value={k[b].revenue} /> },
    { label: "Новые сделки", get: (b) => <span className="num">{k[b].leads}</span> },
    { label: "Выиграно", get: (b) => <span className="num">{k[b].won}</span> },
    { label: "Реклама: расход", get: (b) => <Money value={k[b].spend} /> },
    { label: "Цена лида", get: (b) => (k[b].adLeads ? <Money value={k[b].spend / k[b].adLeads} /> : <span className="text-muted">—</span>) },
    { label: "Визиты", get: (b) => (b === "polar" ? <span className="num">{k.polar.visits ?? 0}</span> : <span className="text-muted">—</span>) },
    { label: "Из них новые гости", get: (b) => (b === "polar" ? <span className="num">{k.polar.firstVisits ?? 0}</span> : <span className="text-muted">—</span>) },
    { label: "Заказы в работе", get: (b) => (b === "homestory" ? <span className="num">{k.homestory.ordersInWork ?? 0}</span> : <span className="text-muted">—</span>) },
  ];

  return (
    <div className="page-wide space-y-8">
      <header>
        <div className="sub first-letter:uppercase">{fmt(now, "EEEE, d MMMM")}</div>
        <h1 className="h1 mt-1">{greeting(now)}, {session?.name?.split(" ")[0] || "Глеб"}</h1>
        <nav aria-label="Быстрые действия" className="mt-4 grid grid-cols-3 gap-2 sm:hidden">
          <Link href="/inbox/new" className="btn-primary min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="chat" className="h-5 w-5" />Звонок</Link>
          {biz.includes("polar") ? <Link href="/bookings/new" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="drop" className="h-5 w-5" />Запись</Link>
            : <Link href="/orders/new" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="order" className="h-5 w-5" />Заказ</Link>}
          <Link href="/finance?pay=1" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="euro" className="h-5 w-5" />Оплата</Link>
        </nav>
      </header>

      <section aria-label="Требует действия" className="card grid grid-cols-2 divide-line overflow-hidden sm:grid-cols-3 lg:grid-flow-col lg:auto-cols-fr lg:divide-x">
        {actions.map((a) => (
          <Link key={a.href} href={a.href} className="group border-b border-line p-4 transition-colors hover:bg-stone/60 lg:border-b-0">
            <div className={clsx("num text-[32px] font-bold leading-none tracking-tight", a.n === 0 ? "text-ink/25" : a.tone === "bad" ? "text-bad" : a.tone === "warn" ? "text-warn" : "text-ink")}>{a.n}</div>
            <div className="mt-2 text-sm font-semibold text-ink">{a.label}</div>
            <div className="text-xs text-muted">{a.hint}</div>
          </Link>
        ))}
        {debtTile && (
          <Link href="/finance" className="group border-b border-line p-4 transition-colors hover:bg-stone/60 lg:border-b-0">
            <div className={clsx("num text-[26px] font-bold leading-none tracking-tight", debtTile.late > 0 ? "text-bad" : "text-warn")}>{debtTile.text}</div>
            <div className="mt-2 text-sm font-semibold text-ink">должны клиенты</div>
            <div className="text-xs text-muted">{debtTile.orders} заказов{debtTile.late > 0 ? `, готовы без оплаты: ${fmtMoney(debtTile.late)}` : ""}</div>
          </Link>
        )}
      </section>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_400px]">
        <section className="min-w-0">
          {overdue.total > 0 && (
            <div className="mb-8" role="region" aria-label="Просроченные задачи">
              <div className="mb-3 flex items-baseline justify-between">
                <h2 className="text-lg font-semibold text-bad">Просроченные задачи</h2>
                <Link href="/tasks?view=overdue" className="text-sm font-semibold text-primary">Все просроченные</Link>
              </div>
              <ul className="card divide-y divide-line border-bad/30">
                {overdue.items.map((t) => (
                  <li key={t.id}><Link href={t.href} className="row-link">
                    <Icon name="clock" className="h-4 w-4 shrink-0 text-bad" />
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{t.title}</span><span className="block text-xs text-bad">просрочено на {lateBy(t.dueAt, now)}</span></span>
                  </Link></li>
                ))}
              </ul>
              {overdue.total > overdue.items.length && <p className="mt-2"><Link href="/tasks?view=overdue" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary hover:underline">Ещё {overdue.total - overdue.items.length}: открыть весь список</Link></p>}
            </div>
          )}
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Сегодня</h2>
            <span className="sub">{today.length ? `${today.length} в расписании` : ""}</span>
          </div>
          {today.length === 0 ? (
            <div className="card px-5 py-8 text-sm text-muted">На сегодня нет визитов, выездов и задач. Хорошее время для контента: <Link className="font-semibold text-primary" href="/content/studio?new=1">создать пост</Link>.</div>
          ) : (
            <>
              {past.length > 0 && (
                <details className="card mb-3 overflow-hidden">
                  <summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold text-muted">Уже прошло: {past.length}</summary>
                  <ol className="divide-y divide-line border-t border-line">
                    {past.map((it, i) => (
                      <li key={i}><Link href={it.href} className={clsx("row-link rail", BIZ[it.biz].rail)}>
                        <span className="num w-12 shrink-0 text-sm font-semibold text-muted">{hm(it.at)}</span>
                        <Icon name={KIND_ICON[it.kind]} className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{it.title}</span><span className="block truncate text-xs text-muted">{it.sub}</span></span>
                      </Link></li>
                    ))}
                  </ol>
                </details>
              )}
              {upcoming.length === 0 ? <div className="card px-5 py-5 text-sm text-muted">На сегодня больше ничего не запланировано.</div> : (
                <ol className="card divide-y divide-line">
                  {upcoming.map((it, i) => (
                    <li key={i}>
                      <Link href={it.href} className={clsx("row-link rail", BIZ[it.biz].rail)}>
                        <span className="num w-12 shrink-0 text-sm font-semibold text-ink">{hm(it.at)}</span>
                        <Icon name={KIND_ICON[it.kind]} className="h-4 w-4 shrink-0 text-muted" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{it.title}</span>
                          <span className="block truncate text-xs text-muted">{it.sub}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}

          <div className="mb-3 mt-8 flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Ждут ответа</h2>
            <Link href="/inbox" className="text-sm font-semibold text-primary">Весь инбокс</Link>
          </div>
          {convs.length === 0 ? <div className="card px-5 py-6 text-sm text-muted">Все клиенты получили ответ.</div> : (
            <ul className="card divide-y divide-line">
              {convs.map(({ c, name }) => {
                const late = c.slaDueAt && c.slaDueAt < now;
                return (
                  <li key={c.id}>
                    <Link href={`/inbox/${c.id}`} className="row-link">
                      <Avatar name={name} size={34} biz={c.business} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-sm font-semibold"><span className="truncate">{name}</span><ChannelIcon channel={c.channel} className="h-3.5 w-3.5 text-muted" /></span>
                        <span className="block truncate text-sm text-muted">{c.lastPreview}</span>
                      </span>
                      <span className={clsx("num shrink-0 text-xs font-semibold", late ? "text-bad" : "text-muted")}>{ago(c.lastMessageAt, now)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="min-w-0 space-y-8">
          <section>
            <h2 className="mb-3 text-lg font-semibold">Цифры за 30 дней</h2>
            <div className="card overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left">
                    <th className="px-4 py-2.5 font-medium text-muted"><span className="sr-only">Показатель</span></th>
                    {biz.map((b) => <th key={b} className="px-4 py-2.5 text-right font-semibold"><span className="inline-flex items-center gap-1.5"><BizDot biz={b} />{BIZ[b].short}</span></th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={r.label}>
                      <td className="px-4 py-2.5 text-muted">{r.label}</td>
                      {biz.map((b) => <td key={b} className="px-4 py-2.5 text-right font-semibold">{r.get(b)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {pending.length > 0 && (
            <section>
              <div className="mb-3 flex items-baseline justify-between">
                <h2 className="text-lg font-semibold">На согласовании</h2>
                <Link href="/content/approvals" className="text-sm font-semibold text-primary">Все</Link>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {pending.map((p) => {
                  const a = previews.get(p.outputAssetIds[0]);
                  return (
                    <Link key={p.id} href={`/content/posts/${p.id}`} className="group relative aspect-[4/5] overflow-hidden rounded-lg border border-line bg-stone-2">
                      {a && a.kind === "image" && <img src={`/api/files/${a.storageKey}`} alt="" className="h-full w-full object-cover" />}
                      <BizDot biz={p.business} className="absolute left-1.5 top-1.5 ring-2 ring-white" />
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

          {risk.length > 0 && (
            <section>
              <div className="mb-3 flex items-baseline justify-between">
                <h2 className="text-lg font-semibold">Polar: давно не были</h2>
                <Link href="/campaigns/new?preset=winback" className="text-sm font-semibold text-primary">Вернуть</Link>
              </div>
              <ul className="card divide-y divide-line">
                {risk.map((c) => (
                  <li key={c.id}><Link href={`/crm/contacts/${c.id}`} className="row-link rail rail-polar">
                    <span className="flex-1 truncate text-sm font-medium">{c.name}</span>
                    <span className="num text-xs text-muted">{c.visits} визитов, последний {c.lastVisitAt ? dm(c.lastVisitAt) : "—"}</span>
                  </Link></li>
                ))}
              </ul>
            </section>
          )}

          {stages.length > 0 && (
            <section>
              <div className="mb-3 flex items-baseline justify-between">
                <h2 className="text-lg font-semibold">Заказы HomeStory</h2>
                <Link href="/orders" className="text-sm font-semibold text-primary">Доска</Link>
              </div>
              <div className="card flex flex-wrap gap-x-5 gap-y-2 p-4 text-sm">
                {stages.map((s) => <Link key={s.stage} href={`/orders?stage=${s.stage}`} className="hover:text-primary"><span className="num font-semibold">{s.n}</span> <span className="text-muted">{lower(s.label)}</span></Link>)}
              </div>
            </section>
          )}
        </aside>
      </div>

      <section aria-label="Jarvis">
        {jarvisReady ? <CommandBar /> : (
          <NotConnected what="Ассистент (AI)" manualAction="все данные доступны в разделах слева, а найти клиента, заказ или задачу можно поиском (⌘K или кнопка «Поиск»)." href="/settings#integrations" hrefLabel="Подключить помощника" />
        )}
      </section>
    </div>
  );
}
