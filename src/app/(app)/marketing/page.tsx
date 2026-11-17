import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { marketingSummary, clampSummaryDays, SUMMARY_PERIODS, type BusinessSummary } from "@/lib/marketing/summary";
import { fmtMoney } from "@/lib/money";
import { BizChip, Tabs } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { MarketingHeader } from "@/components/marketing/header";

export const dynamic = "force-dynamic";

const Num = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
  <div className="p-4"><div className="text-xs text-muted">{label}</div><div className="num mt-1 text-2xl font-bold">{value}</div>{hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}</div>
);

function Block({ b, showChip }: { b: BusinessSummary; showChip: boolean }) {
  const pct = b.budget && b.budget.monthlyCents > 0 ? Math.min(100, Math.round((b.budget.spentMtdCents / b.budget.monthlyCents) * 100)) : null;
  return (
    <section className="card mb-4 overflow-hidden" aria-label={`Сводка ${b.business}`}>
      {showChip && <div className="border-b border-line px-4 py-2.5"><BizChip biz={b.business} /></div>}
      <div className="grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
        <Num label="Расход" value={fmtMoney(b.spendCents)} />
        <Num label="Заявки из рекламы" value={String(b.crmAdLeads)} hint={`всего новых сделок: ${b.crmAllLeads}`} />
        <Num label="Цена заявки" value={b.cplCents !== null ? fmtMoney(b.cplCents) : "—"} hint={b.targetCplCents ? `цель: ${fmtMoney(b.targetCplCents)}` : "цель не задана"} />
        <Num label="Отчёт платформы" value={String(b.platformLeads)} hint="заявки и переписки по данным Meta" />
      </div>
      {b.budget && pct !== null && (
        <div className="border-t border-line px-4 py-3">
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-muted">Бюджет месяца{b.budget.assumed && <span className="ml-1.5 rounded bg-stone-2 px-1.5 py-0.5 text-[11px] font-semibold text-muted">допущение</span>}</span>
            <span className="num font-semibold">{fmtMoney(b.budget.spentMtdCents)} из {fmtMoney(b.budget.monthlyCents)}</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Израсходовано от бюджета месяца">
            <div className={pct >= 100 ? "h-full bg-bad" : "h-full bg-primary"} style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
    </section>
  );
}

export default async function MarketingSummaryPage({ searchParams }: { searchParams: Promise<{ biz?: string; d?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const days = clampSummaryDays(sp.d);
  const sum = await marketingSummary(s, ms, days);
  const q = (d: number) => `?biz=${ms.scope}&d=${d}`;
  const empty = sum.money && sum.blocks.every((b) => b.spendCents === 0 && b.crmAdLeads === 0 && b.crmAllLeads === 0) && !sum.unassigned?.spendCents;
  return (
    <>
      <MarketingHeader ms={ms} title="Маркетинг" sub={`Сколько потратили и сколько заявок пришло, ${sum.from} — ${sum.to}`}
        actions={can(s, "marketing.targets.read") ? <Link href={`/marketing/settings/targets?biz=${ms.scope}`} className="btn-ghost">Цели и бюджет</Link> : undefined} />
      <Tabs active={q(sum.days)} items={SUMMARY_PERIODS.map((d) => ({ href: q(d), label: `${d} дней` }))} />
      {!sum.money ? (
        <EmptyState type="first" title="Деньги скрыты для вашей должности" text="Здесь показываются расход и цена заявки. Посты, материалы и согласования откройте во вкладке «Контент»." action={<Link href="/content" className="btn-primary">Открыть «Контент»</Link>} />
      ) : (
        <>
          {sum.total && (
            <div className="card mb-4 grid grid-cols-2 divide-line sm:divide-x" aria-label="Оба бизнеса: итого">
              <Num label="Расход, оба бизнеса" value={fmtMoney(sum.total.spendCents)} hint="цена заявки у каждого бизнеса своя, не складываем" />
              <Num label="Заявки из рекламы, оба" value={String(sum.total.crmAdLeads)} />
            </div>
          )}
          {empty ? (
            <EmptyState type="first" title="Данных за период нет" text="Расход появится после загрузки отчёта из Ads Manager или подключения кабинета. Заявки берутся из сделок CRM."
              action={<Link href="/ads" className="btn-primary">Загрузить отчёт</Link>} />
          ) : sum.blocks.map((b) => <Block key={b.business} b={b} showChip={ms.isAll} />)}
          {sum.unassigned && sum.unassigned.spendCents > 0 && (
            <p className="card mb-4 px-4 py-3 text-sm" role="note"><span className="font-semibold">Не распределено:</span> расход <span className="num">{fmtMoney(sum.unassigned.spendCents)}</span> без бизнеса. Привяжите кампании на вкладке «Реклама».</p>
          )}
          <details className="mb-6 text-sm text-muted"><summary className="cursor-pointer font-semibold">Откуда цифры</summary>
            <p className="mt-2">Расход: данные кабинета Meta, а за дни без них — загруженный файл (один и тот же день не считается дважды). Заявки из рекламы: новые сделки CRM с источником «Реклама Meta» или заполненной кампанией. Цена заявки = расход / такие заявки. «Отчёт платформы» — справочно.</p>
          </details>
        </>
      )}
    </>
  );
}
