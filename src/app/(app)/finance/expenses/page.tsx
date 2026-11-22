import Link from "next/link";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { getSetting } from "@/lib/settings";
import { listExpenses, syncExpenseApprovals } from "@/lib/billing/expenses";
import { monthBounds, shiftMonth } from "@/lib/finance";
import { ymd } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { categoryLabel } from "@/lib/copy/terms";
import { profit } from "@/lib/numbers/profit";
import { t as tl } from "@/i18n";
import { PageHeader, Empty, Pill } from "@/components/ui";
import { ReceiptUpload } from "@/components/money/receipt-upload";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { notFound } from "next/navigation";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const STATUS: Record<string, [string, "neutral" | "warn" | "ok" | "bad"]> = { draft: ["Черновик", "neutral"], needs_approval: ["Ждёт решения", "warn"], confirmed: ["Записан", "ok"], rejected: ["Отклонён", "bad"], void: ["Аннулирован", "bad"] };
const METHOD: Record<string, string> = { cash: "наличные", card: "карта", transfer: "перевод", other: "другое" };
const chip = (on: boolean) => "inline-flex min-h-[36px] items-center rounded-full border px-3 py-1 text-[13px] font-medium " + (on ? "border-primary bg-primary/[0.08] text-primary" : "border-line text-muted hover:bg-stone");

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ month?: string; status?: string; category?: string; q?: string }> }) {
  const [session, scope, sp] = await Promise.all([getSession(), getScope(), searchParams]);
  const biz: Business | undefined = scope === "all" ? undefined : scope;
  if (!session || !can(session, "finance.read", { business: biz, type: "expense" }) || !(await loadFeatureFlags())["money.expenses"]) notFound();
  const canWrite = can(session, "finance.write", { business: biz, type: "expense" });
  await syncExpenseApprovals().catch(() => 0); // a decision made in «Решения» shows up here
  const { month, from, to } = monthBounds(sp.month);
  const status = sp.status && sp.status in STATUS ? sp.status : undefined;
  const cats = await getSetting("money.expenseCategories");
  const category = cats.some((c) => c.key === sp.category) ? sp.category : undefined;
  const q = (sp.q ?? "").trim().slice(0, 60) || undefined;
  const rows = await listExpenses({ business: biz, status, category, q, month: { from: ymd(from), to: ymd(to) } });
  const label = new Map(cats.map((c) => [c.key, c.label]));
  // Реклама из кабинетов Meta и Google в этот список не входит, но попадает в «Итог месяца»: говорим об этом рядом с суммой списка.
  const adsInMonth = can(session, "ads.read") ? await profit(biz ? [biz] : session.businesses, month, ymd(new Date())).then((p) => p.adsCents).catch(() => 0) : 0;
  const [y, m] = month.split("-").map(Number);
  const href = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams({ month, ...(status ? { status } : {}), ...(category ? { category } : {}), ...(q ? { q } : {}), ...patch } as Record<string, string>);
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/finance/expenses?${p.toString()}`;
  };
  const total = rows.filter((r) => r.status === "confirmed").reduce((a, r) => a + r.amountCents, 0);
  return (
    <div className="page-wide space-y-5">
      <PageHeader title="Расходы" sub="Чек можно сфотографировать: ИИ только предлагает поля, записываете вы."
        actions={canWrite ? <><ReceiptUpload business={biz ?? null} /><Link href="/finance/expenses/new" className="btn-ghost">Ввести вручную</Link></> : undefined} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link className="btn-ghost min-h-[44px] px-3" href={href({ month: shiftMonth(month, -1) })} aria-label="Предыдущий месяц">←</Link>
        <span className="w-36 text-center font-semibold first-letter:uppercase">{MONTHS[m - 1]} {y}</span>
        <Link className="btn-ghost min-h-[44px] px-3" href={href({ month: shiftMonth(month, 1) })} aria-label="Следующий месяц">→</Link>
        <Link className={chip(!status)} href={href({ status: undefined })}>Все</Link>
        {Object.entries(STATUS).map(([k, [l]]) => <Link key={k} className={chip(status === k)} href={href({ status: k })}>{l}</Link>)}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Категория:</span>
        <Link className={chip(!category)} href={href({ category: undefined })}>Все</Link>
        {cats.map((c) => <Link key={c.key} className={chip(category === c.key)} href={href({ category: c.key })}>{c.label}</Link>)}</div>
      {rows.length === 0 ? <Empty title="Расходов за период нет" text={canWrite ? "Загрузите фото чека или введите расход вручную." : "За выбранный период расходов нет."} /> : (
        <>
          <ul className="card divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id}><Link href={`/finance/expenses/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-stone/50">
                <span className="num w-24 text-xs text-muted">{r.spentOn ? r.spentOn.split("-").reverse().join(".") : "без даты"}</span>
                <span className="min-w-0 flex-1 basis-40"><span className="block truncate text-sm font-semibold">{r.supplier || "Поставщик не указан"}</span><span className="block text-xs text-muted">{categoryLabel(r.category, label.get(r.category))} · {METHOD[r.method === "bank" ? "transfer" : r.method] ?? METHOD.other} · {r.business === "polar" ? "Polar" : r.business === "homestory" ? "HomeStory" : "общий"}</span></span>
                <Pill tone={STATUS[r.status]?.[1] ?? "neutral"}>{STATUS[r.status]?.[0] ?? r.status}</Pill>
                <span className={"num w-28 text-right font-semibold " + (r.status === "void" || r.status === "rejected" ? "line-through text-muted" : "")}>{eur(r.amountCents)}</span>
              </Link></li>
            ))}
          </ul>
          <p className="text-right text-sm text-muted">Записано за период: <span className="num font-semibold text-ink">{eur(total)}</span></p>
          {adsInMonth > 0 && <p className="text-right text-xs text-muted">{tl("numbers.expenses.adsNote", { sum: eur(adsInMonth) })}</p>}
        </>
      )}
    </div>
  );
}
