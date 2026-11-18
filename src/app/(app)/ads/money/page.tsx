import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { loadMoney, isMonth } from "@/lib/marketing/money";
import { manualSpendList } from "@/lib/marketing/manual-spend";
import { dayShift } from "@/lib/marketing/period";
import { ymd } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { MarketingHeader } from "@/components/marketing/header";
import { MoneyView } from "@/components/marketing/money-view";
import { ManualSpendForm, MoneySettingsForm } from "@/components/marketing/money-forms";
import { EmptyState } from "@/components/ui/empty-state";

export const dynamic = "force-dynamic";

const monthShift = (m: string, n: number) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

/** Деньги маркетинга (M1-8): месяц в деньгах: расход с НДС, темп, выручка новых клиентов, результат, источники с «Не определён». За флагом `ads.funnel`. */
export default async function AdsMoneyPage({ searchParams }: { searchParams: Promise<{ biz?: string; m?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.funnel"] !== true || !can(s, "ads.read")) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const today = ymd(new Date());
  const month = isMonth(sp.m) ? sp.m : today.slice(0, 7);
  const screen = await loadMoney(s, ms.biz.filter((b) => can(s, "ads.read", { business: b })), month, today);
  const q = (m: string) => `?biz=${ms.scope}&m=${m}`;
  const owner = s.role === "owner";
  const showChip = ms.biz.length > 1;
  const manual = await Promise.all(screen.businesses.map(async (b) => ({ b: b.business, rows: await manualSpendList(s, b.business, 8) })));
  return (
    <>
      <MarketingHeader ms={ms} title="Деньги маркетинга" sub={`${screen.label}: расход, выручка новых клиентов и результат`} />
      <nav className="mb-4 flex items-center gap-3 text-sm" aria-label="Месяц">
        <Link className="btn-ghost" href={q(monthShift(month, -1))}>← {monthShift(month, -1)}</Link><span className="font-semibold">{screen.label}</span>
        {month < today.slice(0, 7) && <Link className="btn-ghost" href={q(monthShift(month, 1))}>{monthShift(month, 1)} →</Link>}
      </nav>
      {screen.businesses.length === 0 && <EmptyState type="first" title="Нет доступных бизнесов" text="Деньги маркетинга видят владелец и менеджер своего бизнеса." />}
      {screen.total && (
        <div className="card mb-4 grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x" aria-label="Оба бизнеса: итого">
          {[["Расход, оба", screen.total.spend.totalCents], ["Выручка новых клиентов, оба", screen.total.revenue.cents], ["Результат, оба", screen.total.resultCents]].map(([l, v]) => <div key={String(l)} className="p-4"><div className="text-xs text-muted">{l}</div><div className="num mt-1 text-xl font-bold">{fmtMoney(Number(v))}</div></div>)}
          <div className="p-4"><div className="text-xs text-muted">Выручка на 1 € расхода</div><div className="num mt-1 text-xl font-bold">{screen.total.merX !== null ? screen.total.merX.toFixed(2).replace(".", ",") : "—"}</div></div>
        </div>
      )}
      {screen.businesses.map((m) => {
        const canEdit = can(s, "ads.propose", { business: m.business });
        const rows = manual.find((x) => x.b === m.business)?.rows ?? [];
        return (
          <MoneyView key={m.business} m={m} showChip={showChip} canEdit={canEdit} extra={
            <div className="space-y-3">
              {canEdit && <ManualSpendForm business={m.business} defaultFrom={dayShift(today, -7)} defaultTo={dayShift(today, -1)} rows={rows.map((r) => ({ id: r.id, periodFrom: r.periodFrom, periodTo: r.periodTo, spendCents: r.spendCents, note: r.note }))} />}
              {owner && <MoneySettingsForm business={m.business} vatPct={m.settings.vatNonrecoverablePct} same={m.settings.sameLegalEntity} entity={m.settings.legalEntity} payer={m.payers.find((p) => p.platform === "meta") ?? null} />}
            </div>} />
        );
      })}
    </>
  );
}
