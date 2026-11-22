import Link from "next/link";
import clsx from "clsx";
import type { Business } from "@/lib/db/schema";
import type { OwnerToday } from "@/lib/today/owner";
import type { Digest } from "@/lib/digest";

import { fmtMoney } from "@/lib/money";
import { agenda, kpis, latestConversations, overdueTasks } from "@/lib/overview";
import { BIZ } from "@/lib/scope";
import { hm, ago } from "@/lib/time";
import { Icon, BizDot, ChannelIcon, Avatar, Money } from "@/components/ui";
import { RemindDebtsButton, WritePassesButton } from "./actions";
import { GoalsBlock } from "@/components/metrics/goals-block";
import { t as tl } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "auto" });
const sgn = (c: number) => `${c >= 0 ? "+" : "−"}${eur(Math.abs(c))}`;
/** «Анна: 1 · без исполнителя: 2» — у каждого числа видно, чьё оно. */
const teamHint = (team: { name: string; n: number }[]) =>
  team.slice(0, 3).map((x) => tl("today.ownerView.t", { name: x.name === tl("today.owner.bezIspolnitelya") ? tl("today.ownerView.bezIspolnitelya") : x.name.split(" ")[0], n: x.n })).join(" · ");
const KIND_ICON = { visit: "drop", measure: "pin", pickup: "order", delivery: "order", task: "task" } as const;

export type GreenInfo = { green: number; total: number; groups: { label: string; n: number }[] };

/** «Сегодня» владельца и менеджера (SPEC §3.1): решения → горит → деньги → сводка → мой день. */
export async function OwnerView({ biz, today, dg, green, money, canEditGoals = false }: { biz: Business[]; today: OwnerToday; dg: Digest; green: GreenInfo; money: boolean; canEditGoals?: boolean }) {
  const f = today.facts;
  const now = today.at;
  const [ag, overdue, convs, k] = await Promise.all([agenda(biz, now), overdueTasks(biz, 4), latestConversations(biz, 3), kpis(biz, new Date(now.getTime() - 30 * 86_400_000), now)]);
  const upcoming = ag.filter((t) => t.at >= now), past = ag.filter((t) => t.at < now);
  const tiles = [
    f.unanswered > 0 && { key: "u", n: f.unanswered, label: tl("today.ownerView.klientZhdetOtveta", { unanswered: f.unanswered }), hint: f["unanswered.late"] ? tl("today.ownerView.izNihDolsheMinut", { unansweredLate: f["unanswered.late"] }) : tl("today.ownerView.vPerepiske"), tone: f["unanswered.late"] ? "bad" : "ink", href: "/inbox", action: tl("common.common.otkryt") },
    f["tasks.overdue"] > 0 && { key: "o", n: f["tasks.overdue"], label: tl("today.ownerView.zadachaKomandyProsrochena", { tasksOverdue: f["tasks.overdue"] }), hint: teamHint(today.team), tone: "bad", href: "/tasks?view=overdue", action: tl("today.ownerView.komuChto") },
    f["orders.stuck"] > 0 && { key: "s", n: f["orders.stuck"], label: tl("today.ownerView.zakazZastryal", { ordersStuck: f["orders.stuck"] }), hint: tl("today.ownerView.bolsheDneyNaEtape"), tone: "warn", href: "/orders", action: tl("today.ownerView.chtoMeshaet") },
    money && f["debt.orders"] > 0 && { key: "d", n: eur(f["debt.cents"]), label: tl("today.ownerView.dolzhnyKlienty"), hint: tl("today.ownerView.zakaz", { debtOrders: f["debt.orders"], debtLate: f["debt.late"] ? tl("today.ownerView.prosrocheno", { debtLate: eur(f["debt.late"]) }) : "" }), tone: f["debt.late"] ? "bad" : "warn", href: "/finance#debts", action: "debt" },
  ].filter(Boolean) as { key: string; n: number | string; label: string; hint: string; tone: string; href: string; action: string }[];

  return (
    <div className="space-y-6">
      <section aria-label={tl("today.ownerView.utrennieResheniya")} className="card flex flex-wrap items-center gap-x-6 gap-y-2 p-4">
        {green.total === 0 ? <p className="text-sm font-semibold text-ok-text">{tl("today.ownerView.resheniyNet")}</p> : (
          <>
            <div className="min-w-0 flex-1 basis-64">
              <div className="text-base font-semibold">{tl("today.ownerView.reshenieZhdetVasMin", { total: green.total, total2: Math.max(1, Math.round(green.total / 6)) })}</div>
              <div className="mt-0.5 text-xs text-muted">{green.groups.map((g) => `${g.n} ${g.label}`).join(" · ")}</div>
            </div>
            {green.green > 0 && <Link href="/decisions" className="btn-primary min-h-[44px]">{tl("today.ownerView.utverditZelenye", { green: green.green })}</Link>}
            <Link href="/decisions" className="text-sm font-semibold text-primary">{tl("today.ownerView.razobratPoOdnoy")}</Link>
          </>
        )}
      </section>

      <section aria-label={tl("today.ownerView.gorit")}>
        <h2 className="mb-2 text-sm font-semibold text-muted">{tl("today.ownerView.gorit")}</h2>
        {tiles.length === 0 ? <div className="card px-4 py-4 text-sm text-ok-text">{tl("today.ownerView.nichegoNeGorit")}</div> : (
          <div className="card grid grid-cols-2 divide-line overflow-hidden lg:grid-flow-col lg:auto-cols-fr lg:divide-x">
            {tiles.map((t) => (
              <div key={t.key} className="border-b border-line p-4 lg:border-b-0">
                <Link href={t.href} className="block">
                  <div className={clsx("num whitespace-nowrap text-display font-bold leading-none tracking-tight", t.tone === "bad" ? "text-bad-text" : t.tone === "warn" ? "text-warn-text" : "text-ink")}>{t.n}</div>
                  <div className="mt-2 text-sm font-semibold lg:min-h-[2.5rem]">{t.label}</div><div className="min-h-[1rem] text-xs text-muted">{t.hint}</div>
                </Link>
                <div className="mt-2">{t.action === "debt" ? (f["debt.remindable"] > 0 ? <RemindDebtsButton n={f["debt.remindable"]} className="btn-ghost min-h-[44px] px-3 text-sm" /> : <span className="text-xs text-muted">{tl("today.ownerView.napominaniyaNaSegodnyaGotovy")}</span>) : <Link href={t.href} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">{t.action}</Link>}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {money && (
        <Link href="/finance" aria-label={tl("today.ownerView.dengiSegodnya")} className="card block px-4 py-3 text-sm hover:bg-stone/50">
          <span className="font-semibold">{tl("today.ownerView.dengi")}</span>{tl("today.ownerView.segodnya")}<b className="num">{sgn(f["money.today"])}</b>{tl("today.ownerView.vchera")}<b className="num">{sgn(f["money.yesterday"])}</b>{tl("today.ownerView.dney")}<b className="num">{sgn(f["money.week"])}</b>{f["money.altegio.week"] > 0 && <span className="text-muted">{tl("today.ownerView.izNihVizityPolar", { moneyAltegioWeek: eur(f["money.altegio.week"]) })}</span>}
          {biz.includes("homestory") && <>{tl("today.ownerView.dolzhny")}<b className="num text-warn-text">{eur(f["debt.cents"])}</b>{f["debt.late"] > 0 && <>{tl("today.ownerView.prosrocheno2")}<b className="num text-bad-text">{eur(f["debt.late"])}</b>)</>} ▸</>}
        </Link>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <section aria-label={tl("today.ownerView.moyDen")}>
            <div className="mb-2 flex items-baseline justify-between"><h2 className="text-lg font-semibold">{tl("today.ownerView.moyDen")}</h2><span className="sub">{ag.length ? tl("today.ownerView.vRaspisanii", { length: ag.length }) : ""}</span></div>
            {overdue.total > 0 && (
              <ul className="card mb-3 divide-y divide-line border-bad/30">{overdue.items.map((t) => (
                <li key={t.id}><Link href={t.href} className="row-link"><Icon name="clock" className="h-4 w-4 shrink-0 text-bad-text" /><span className="min-w-0 flex-1 truncate text-sm font-medium">{t.title}</span><span className="text-xs text-bad-text">{tl("today.ownerView.prosrocheno3", { dueAt: ago(t.dueAt) })}</span></Link></li>))}
              </ul>)}
            {ag.length === 0 ? <div className="card px-5 py-6 text-sm text-muted">{tl("today.ownerView.naSegodnyaNetVizitov")}<Link className="font-semibold text-primary" href="/content/studio?new=1">{tl("today.ownerView.sozdatPost")}</Link>.</div> : (
              <>
                {past.length > 0 && <details className="card mb-3 overflow-hidden"><summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold text-muted">{tl("today.ownerView.uzheProshlo", { length: past.length })}</summary>
                  <ol className="divide-y divide-line border-t border-line">{past.map((it, i) => <li key={i}><Link href={it.href} className={clsx("row-link rail", BIZ[it.biz].rail)}><span className="num w-12 shrink-0 text-sm font-semibold text-muted">{hm(it.at)}</span><span className="min-w-0 flex-1 truncate text-sm">{it.title}</span></Link></li>)}</ol></details>}
                {upcoming.length === 0 ? <div className="card px-5 py-5 text-sm text-muted">{tl("today.ownerView.bolsheNichegoNeZaplanirovano")}</div> : (
                  <ol className="card divide-y divide-line">{upcoming.map((it, i) => (
                    <li key={i}><Link href={it.href} className={clsx("row-link rail", BIZ[it.biz].rail)}><span className="num w-12 shrink-0 text-sm font-semibold">{hm(it.at)}</span><Icon name={KIND_ICON[it.kind]} className="h-4 w-4 shrink-0 text-muted" />
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{it.title}</span><span className="block truncate text-xs text-muted">{it.sub}</span></span></Link></li>))}</ol>)}
              </>)}
          </section>

          {convs.length > 0 && (
            <section aria-label={tl("today.ownerView.zhdutOtveta")}><div className="mb-2 flex items-baseline justify-between"><h2 className="text-lg font-semibold">{tl("today.ownerView.zhdutOtveta")}</h2><Link href="/inbox" className="text-sm font-semibold text-primary">{tl("today.ownerView.vsyaPerepiska")}</Link></div>
              <ul className="card divide-y divide-line">{convs.map(({ c, name }) => (
                <li key={c.id}><Link href={`/inbox/${c.id}`} className="row-link"><Avatar name={name} size={34} biz={c.business} />
                  <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5 text-sm font-semibold"><span className="truncate">{name}</span><ChannelIcon channel={c.channel} className="h-3.5 w-3.5 text-muted" /></span><span className="block truncate text-sm text-muted">{c.lastPreview}</span></span>
                  <span className={clsx("num shrink-0 text-xs font-semibold", c.slaDueAt && c.slaDueAt < now ? "text-bad-text" : "text-muted")}>{ago(c.lastMessageAt, now)}</span></Link></li>))}</ul></section>)}
        </div>

        <aside className="min-w-0 space-y-6">
          <section aria-label={tl("today.ownerView.svodkaDnya")} className="card p-4">
            <h2 className="mb-2 text-sm font-semibold text-muted">{tl("today.ownerView.faktyDnya")}</h2>
            <ul className="space-y-1.5 text-sm">{dg.lines.map((l) => <li key={l.key}>{l.href ? <Link href={l.href} className="hover:text-primary">• {l.text}</Link> : <>• {l.text}</>}</li>)}</ul>
            <Link href="/finance" className="mt-3 inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">{tl("today.ownerView.vseCifry")}</Link>
          </section>

          <GoalsBlock biz={biz} now={now} money={money} canEdit={canEditGoals} />

          {biz.includes("polar") && (today.lapsedGuests.length > 0 || today.endingPasses.length > 0) && (
            <section aria-label="Polar" className="card divide-y divide-line">
              {today.lapsedGuests.length > 0 && <div className="flex items-center justify-between gap-2 p-4 text-sm"><span>{tl("today.ownerView.davnoNeByli")}<b>{today.lapsedGuests.length}</b></span><Link href="/campaigns/new?preset=winback" className="font-semibold text-primary">{tl("today.ownerView.vernut")}</Link></div>}
              {today.endingPasses.length > 0 && <div className="flex items-center justify-between gap-2 p-4 text-sm"><span>{tl("today.ownerView.abonementyNaGrani")}<b>{today.endingPasses.length}</b></span><WritePassesButton className="btn-ghost px-3 text-sm" /></div>}
            </section>)}

          <details className="card"><summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{tl("today.ownerView.cifryZaDney")}</summary>
            <table className="w-full border-t border-line text-sm"><thead><tr className="text-left"><th className="px-4 py-2 text-muted"><span className="sr-only">{tl("today.ownerView.pokazatel")}</span></th>{biz.map((b) => <th key={b} className="px-4 py-2 text-right"><span className="inline-flex items-center gap-1.5"><BizDot biz={b} />{BIZ[b].short}</span></th>)}</tr></thead>
              <tbody className="divide-y divide-line">{[
                money && [tl("today.ownerView.polucheno"), (b: Business) => <Money key={b} value={k[b].revenue} />], [tl("today.ownerView.novyeSdelki"), (b: Business) => <span key={b} className="num">{k[b].leads}</span>], [tl("today.ownerView.vyigrano"), (b: Business) => <span key={b} className="num">{k[b].won}</span>],
              ].filter(Boolean).map((r) => { const [label, get] = r as [string, (b: Business) => React.ReactNode]; return <tr key={label}><td className="px-4 py-2 text-muted">{label}</td>{biz.map((b) => <td key={b} className="px-4 py-2 text-right font-semibold">{get(b)}</td>)}</tr>; })}</tbody></table></details>
        </aside>
      </div>
    </div>
  );
}
