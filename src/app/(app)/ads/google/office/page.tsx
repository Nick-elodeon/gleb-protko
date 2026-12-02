import Link from "next/link";
import clsx from "clsx";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { G_PERIOD_LABEL } from "@/lib/ads/google-overview";
import { listOffice, officePeriod, OFFICE_PERIODS } from "@/lib/ads/office/run";
import { GoogleSubNav, chip, type GQ } from "@/components/ads/google/parts";
import { OfficeHistory, OfficeIntro, costText } from "@/components/ads/google/office";
import { OfficeRunButton } from "@/components/ads/google/office-actions";
import { BIZ_LABEL } from "@/components/ads/google/labels";
import type { OfficeReport } from "@/lib/ads/office/types";
import { googleGuard } from "../_guard";

export const dynamic = "force-dynamic";

/**
 * «Google → Офис маркетологов»: several expert roles read the cabinet's numbers of one business and the chief writes one report with
 * prioritized actions. A report per business and period is stored (cache): the same numbers open the stored one; «Пересчитать» runs again.
 */
export default async function GoogleOfficePage({ searchParams }: { searchParams: Promise<GQ> }) {
  const { s, specialist } = await googleGuard();
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const p = (OFFICE_PERIODS as readonly string[]).includes(sp.p ?? "") ? sp.p! : "30d";
  const period = officePeriod(p);
  const mine = ms.biz.filter((b) => can(s, "ads.analyze", { business: b }));
  const blocks = await Promise.all(mine.map(async (b) => ({ b, rows: await listOffice(s, b) })));
  const href = (k: string) => `/ads/google/office?${new URLSearchParams(Object.entries({ biz: sp.biz, p: k === "30d" ? undefined : k }).filter((e): e is [string, string] => !!e[1])).toString()}`;
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Офис маркетологов" sub="Разбор рекламы Google несколькими экспертами: один отчёт с действиями по приоритету." ms={ms} />
      <GoogleSubNav q={{ biz: sp.biz, p: sp.p }} on="office" specialist={specialist} />
      <OfficeIntro />
      <div className="-mx-4 mb-4 flex items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Период">
        {OFFICE_PERIODS.map((k) => <Link key={k} href={href(k)} aria-current={p === k ? "true" : undefined} className={clsx(chip(p === k))}>{G_PERIOD_LABEL[k]}</Link>)}
      </div>
      {mine.length === 0 && <div className="card px-5 py-8 text-center text-sm text-muted">Анализ рекламы доступен владельцу и менеджеру бизнеса.</div>}
      {blocks.map(({ b, rows }) => {
        const same = rows.filter((r) => String(r.periodFrom) === period.from && String(r.periodTo) === period.to);
        const last = same.find((r) => r.status === "done");
        const live = same.find((r) => r.status === "queued" || r.status === "running");
        const rep = last?.report as unknown as OfficeReport | null;
        return (
          <section key={b} aria-label={BIZ_LABEL[b]} className="mb-8" data-biz={b}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold">{BIZ_LABEL[b]}</h2>
              <span className="text-sm text-muted">{period.from.split("-").reverse().join(".")} — {period.to.split("-").reverse().join(".")}</span>
              <span className="ml-auto flex gap-2">
                {live ? <Link href={`/ads/google/office/${live.id}`} className="btn-ghost">Идёт анализ…</Link> : <OfficeRunButton business={b} p={p} label={last ? "Открыть или обновить" : "Запустить анализ"} />}
                {last && !live && <OfficeRunButton business={b} p={p} force />}
              </span>
            </div>
            {last && rep && (
              <Link href={`/ads/google/office/${last.id}`} className="card mb-3 block p-4 hover:border-primary">
                <p className="font-semibold">{rep.verdict || "Отчёт готов"}</p>
                <p className="mt-1 line-clamp-3 text-sm text-ink-2">{rep.summary}</p>
                <p className="mt-2 text-xs text-muted">Действий: {rep.actions.length} · {last.mode === "ai" ? "ИИ" : "по правилам"} · стоимость {costText(last.costCents)}</p>
              </Link>
            )}
            <h3 className="mb-1 text-sm font-semibold">Все отчёты</h3>
            <OfficeHistory rows={rows} />
          </section>
        );
      })}
    </div>
  );
}
