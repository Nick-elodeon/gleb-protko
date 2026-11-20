import Link from "next/link";
import clsx from "clsx";
import type { Business } from "@/lib/db/schema";
import type { OwnerToday } from "@/lib/today/owner";
import type { Digest } from "@/lib/digest";
import { plural } from "@/lib/digest";
import { fmtMoney } from "@/lib/money";
import { agenda, kpis, latestConversations, overdueTasks } from "@/lib/overview";
import { BIZ } from "@/lib/scope";
import { hm, ago } from "@/lib/time";
import { Icon, BizDot, ChannelIcon, Avatar, Money } from "@/components/ui";
import { RemindDebtsButton, WritePassesButton } from "./actions";
import { GoalsBlock } from "@/components/metrics/goals-block";

const eur = (c: number) => fmtMoney(c, { decimals: "auto" });
const sgn = (c: number) => `${c >= 0 ? "+" : "−"}${eur(Math.abs(c))}`;
/** «Анна: 1 · без исполнителя: 2» — у каждого числа видно, чьё оно. */
const teamHint = (team: { name: string; n: number }[]) =>
  team.slice(0, 3).map((x) => `${x.name === "Без исполнителя" ? "без исполнителя" : x.name.split(" ")[0]}: ${x.n}`).join(" · ");
const KIND_ICON = { visit: "drop", measure: "pin", pickup: "order", delivery: "order", task: "task" } as const;

export type GreenInfo = { green: number; total: number; groups: { label: string; n: number }[] };

/** «Сегодня» владельца и менеджера (SPEC §3.1): решения → горит → деньги → сводка → мой день. */
export async function OwnerView({ biz, today, dg, green, money, canEditGoals = false }: { biz: Business[]; today: OwnerToday; dg: Digest; green: GreenInfo; money: boolean; canEditGoals?: boolean }) {
  const f = today.facts;
  const now = today.at;
  const [ag, overdue, convs, k] = await Promise.all([agenda(biz, now), overdueTasks(biz, 4), latestConversations(biz, 3), kpis(biz, new Date(now.getTime() - 30 * 86_400_000), now)]);
  const upcoming = ag.filter((t) => t.at >= now), past = ag.filter((t) => t.at < now);
  const tiles = [
    f.unanswered > 0 && { key: "u", n: f.unanswered, label: plural(f.unanswered, "клиент ждёт ответа", "клиента ждут ответа", "клиентов ждут ответа"), hint: f["unanswered.late"] ? `из них ${f["unanswered.late"]} — дольше 15 минут` : "в «Переписке»", tone: f["unanswered.late"] ? "bad" : "ink", href: "/inbox", action: "Открыть" },
    f["tasks.overdue"] > 0 && { key: "o", n: f["tasks.overdue"], label: plural(f["tasks.overdue"], "задача команды просрочена", "задачи команды просрочены", "задач команды просрочены"), hint: teamHint(today.team), tone: "bad", href: "/tasks?view=overdue", action: "Кому что ▸" },
    f["orders.stuck"] > 0 && { key: "s", n: f["orders.stuck"], label: plural(f["orders.stuck"], "заказ застрял", "заказа застряли", "заказов застряли"), hint: "больше 7 дней на этапе", tone: "warn", href: "/orders", action: "Что мешает ▸" },
    money && f["debt.orders"] > 0 && { key: "d", n: eur(f["debt.cents"]), label: "должны клиенты", hint: `${f["debt.orders"]} ${plural(f["debt.orders"], "заказ", "заказа", "заказов")}${f["debt.late"] ? `, просрочено ${eur(f["debt.late"])}` : ""}`, tone: f["debt.late"] ? "bad" : "warn", href: "/finance#debts", action: "debt" },
  ].filter(Boolean) as { key: string; n: number | string; label: string; hint: string; tone: string; href: string; action: string }[];

  return (
    <div className="space-y-6">
      <section aria-label="Утренние решения" className="card flex flex-wrap items-center gap-x-6 gap-y-2 p-4">
        {green.total === 0 ? <p className="text-sm font-semibold text-ok-text">Решений нет ✓</p> : (
          <>
            <div className="min-w-0 flex-1 basis-64">
              <div className="text-base font-semibold">{green.total} {plural(green.total, "решение ждёт", "решения ждут", "решений ждут")} вас · ≈{Math.max(1, Math.round(green.total / 6))} мин</div>
              <div className="mt-0.5 text-xs text-muted">{green.groups.map((g) => `${g.n} ${g.label}`).join(" · ")}</div>
            </div>
            {green.green > 0 && <Link href="/decisions" className="btn-primary min-h-[44px]">Утвердить зелёные ({green.green})</Link>}
            <Link href="/decisions" className="text-sm font-semibold text-primary">Разобрать по одной ▸</Link>
          </>
        )}
      </section>

      <section aria-label="Горит">
        <h2 className="mb-2 text-sm font-semibold text-muted">Горит</h2>
        {tiles.length === 0 ? <div className="card px-4 py-4 text-sm text-ok-text">Ничего не горит ✓</div> : (
          <div className="card grid grid-cols-2 divide-line overflow-hidden lg:grid-flow-col lg:auto-cols-fr lg:divide-x">
            {tiles.map((t) => (
              <div key={t.key} className="border-b border-line p-4 lg:border-b-0">
                <Link href={t.href} className="block">
                  <div className={clsx("num text-[28px] font-bold leading-none tracking-tight", t.tone === "bad" ? "text-bad-text" : t.tone === "warn" ? "text-warn-text" : "text-ink")}>{t.n}</div>
                  <div className="mt-2 text-sm font-semibold">{t.label}</div><div className="min-h-[1rem] text-xs text-muted">{t.hint}</div>
                </Link>
                <div className="mt-2">{t.action === "debt" ? (f["debt.remindable"] > 0 ? <RemindDebtsButton n={f["debt.remindable"]} className="btn-ghost min-h-[44px] px-3 text-sm" /> : <span className="text-xs text-muted">Напоминания на сегодня готовы</span>) : <Link href={t.href} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">{t.action}</Link>}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {money && (
        <Link href="/finance" aria-label="Деньги сегодня" className="card block px-4 py-3 text-sm hover:bg-stone/50">
          <span className="font-semibold">Деньги:</span> сегодня <b className="num">{sgn(f["money.today"])}</b> · вчера <b className="num">{sgn(f["money.yesterday"])}</b> · 7 дней <b className="num">{sgn(f["money.week"])}</b>{f["money.altegio.week"] > 0 && <span className="text-muted"> (из них {eur(f["money.altegio.week"])} — визиты Polar в Altegio, где оплата ещё не отмечена)</span>}
          {biz.includes("homestory") && <> · должны <b className="num text-warn-text">{eur(f["debt.cents"])}</b>{f["debt.late"] > 0 && <> (просрочено <b className="num text-bad-text">{eur(f["debt.late"])}</b>)</>} ▸</>}
        </Link>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <section aria-label="Мой день">
            <div className="mb-2 flex items-baseline justify-between"><h2 className="text-lg font-semibold">Мой день</h2><span className="sub">{ag.length ? `${ag.length} в расписании` : ""}</span></div>
            {overdue.total > 0 && (
              <ul className="card mb-3 divide-y divide-line border-bad/30">{overdue.items.map((t) => (
                <li key={t.id}><Link href={t.href} className="row-link"><Icon name="clock" className="h-4 w-4 shrink-0 text-bad-text" /><span className="min-w-0 flex-1 truncate text-sm font-medium">{t.title}</span><span className="text-xs text-bad-text">просрочено {ago(t.dueAt)}</span></Link></li>))}
              </ul>)}
            {ag.length === 0 ? <div className="card px-5 py-6 text-sm text-muted">На сегодня нет визитов, выездов и задач. Хорошее время для контента: <Link className="font-semibold text-primary" href="/content/studio?new=1">создать пост</Link>.</div> : (
              <>
                {past.length > 0 && <details className="card mb-3 overflow-hidden"><summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold text-muted">Уже прошло: {past.length}</summary>
                  <ol className="divide-y divide-line border-t border-line">{past.map((it, i) => <li key={i}><Link href={it.href} className={clsx("row-link rail", BIZ[it.biz].rail)}><span className="num w-12 shrink-0 text-sm font-semibold text-muted">{hm(it.at)}</span><span className="min-w-0 flex-1 truncate text-sm">{it.title}</span></Link></li>)}</ol></details>}
                {upcoming.length === 0 ? <div className="card px-5 py-5 text-sm text-muted">Больше ничего не запланировано.</div> : (
                  <ol className="card divide-y divide-line">{upcoming.map((it, i) => (
                    <li key={i}><Link href={it.href} className={clsx("row-link rail", BIZ[it.biz].rail)}><span className="num w-12 shrink-0 text-sm font-semibold">{hm(it.at)}</span><Icon name={KIND_ICON[it.kind]} className="h-4 w-4 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{it.title}</span><span className="block truncate text-xs text-muted">{it.sub}</span></span></Link></li>))}</ol>)}
              </>)}
          </section>

          {convs.length > 0 && (
            <section aria-label="Ждут ответа"><div className="mb-2 flex items-baseline justify-between"><h2 className="text-lg font-semibold">Ждут ответа</h2><Link href="/inbox" className="text-sm font-semibold text-primary">Вся переписка</Link></div>
              <ul className="card divide-y divide-line">{convs.map(({ c, name }) => (
                <li key={c.id}><Link href={`/inbox/${c.id}`} className="row-link"><Avatar name={name} size={34} biz={c.business} />
                  <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5 text-sm font-semibold"><span className="truncate">{name}</span><ChannelIcon channel={c.channel} className="h-3.5 w-3.5 text-muted" /></span><span className="block truncate text-sm text-muted">{c.lastPreview}</span></span>
                  <span className={clsx("num shrink-0 text-xs font-semibold", c.slaDueAt && c.slaDueAt < now ? "text-bad-text" : "text-muted")}>{ago(c.lastMessageAt, now)}</span></Link></li>))}</ul></section>)}
        </div>

        <aside className="min-w-0 space-y-6">
          <section aria-label="Сводка дня" className="card p-4">
            <h2 className="mb-2 text-sm font-semibold text-muted">Факты дня</h2>
            <ul className="space-y-1.5 text-sm">{dg.lines.map((l) => <li key={l.key}>{l.href ? <Link href={l.href} className="hover:text-primary">• {l.text}</Link> : <>• {l.text}</>}</li>)}</ul>
            <Link href="/finance" className="mt-3 inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">Все цифры ▸</Link>
          </section>

          <GoalsBlock biz={biz} now={now} money={money} canEdit={canEditGoals} />

          {biz.includes("polar") && (today.lapsedGuests.length > 0 || today.endingPasses.length > 0) && (
            <section aria-label="Polar" className="card divide-y divide-line">
              {today.lapsedGuests.length > 0 && <div className="flex items-center justify-between gap-2 p-4 text-sm"><span>Давно не были: <b>{today.lapsedGuests.length}</b></span><Link href="/campaigns/new?preset=winback" className="font-semibold text-primary">Вернуть</Link></div>}
              {today.endingPasses.length > 0 && <div className="flex items-center justify-between gap-2 p-4 text-sm"><span>Абонементы на грани: <b>{today.endingPasses.length}</b></span><WritePassesButton className="btn-ghost px-3 text-sm" /></div>}
            </section>)}

          <details className="card"><summary className="cursor-pointer px-4 py-3 text-sm font-semibold">Цифры за 30 дней</summary>
            <table className="w-full border-t border-line text-sm"><thead><tr className="text-left"><th className="px-4 py-2 text-muted"><span className="sr-only">Показатель</span></th>{biz.map((b) => <th key={b} className="px-4 py-2 text-right"><span className="inline-flex items-center gap-1.5"><BizDot biz={b} />{BIZ[b].short}</span></th>)}</tr></thead>
              <tbody className="divide-y divide-line">{[
                money && ["Получено", (b: Business) => <Money key={b} value={k[b].revenue} />], ["Новые сделки", (b: Business) => <span key={b} className="num">{k[b].leads}</span>], ["Выиграно", (b: Business) => <span key={b} className="num">{k[b].won}</span>],
              ].filter(Boolean).map((r) => { const [label, get] = r as [string, (b: Business) => React.ReactNode]; return <tr key={label}><td className="px-4 py-2 text-muted">{label}</td>{biz.map((b) => <td key={b} className="px-4 py-2 text-right font-semibold">{get(b)}</td>)}</tr>; })}</tbody></table></details>
        </aside>
      </div>
    </div>
  );
}
