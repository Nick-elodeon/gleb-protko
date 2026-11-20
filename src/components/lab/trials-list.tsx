import Link from "next/link";
import { BizDot } from "@/components/ui";
import { StatusBadge } from "@/components/ui/status-badge";
import { InfoTip } from "@/components/ui/info-tip";
import { EmptyState } from "@/components/ui/empty-state";
import type { Trials } from "@/lib/lab/trials";

/** «Что попробовать» для владельца: проба, статус «Идёт»/«Итог», сумма в €, вывод кода одной строкой. Без доски и вкладок. */
export function TrialsList({ data }: { data: Trials }) {
  return (
    <section aria-label="Что попробовать" data-testid="trials-list" className="space-y-3">
      <div>
        <h1 className="text-h1 font-semibold">Что попробовать</h1>
        <p className="text-small text-muted">Что проверяем, на какие деньги и что вышло. Вывод считает код.</p>
      </div>
      {data.sumLine && <p className="text-small text-ink-2" data-testid="trials-sum">{data.sumLine}.</p>}
      {data.rows.length === 0 ? (
        <EmptyState kind="first" title="Проб пока нет" text="Пробы появятся, когда вы или ИИ запустите проверку идеи." />
      ) : (
        <ul className="card divide-y divide-line">
          {data.rows.map((t) => (
            <li key={t.id} data-trial-status={t.status} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-start sm:gap-4">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 font-semibold">
                  {t.business && <BizDot biz={t.business as "polar" | "homestory"} />}
                  <Link href={t.href} className="min-w-0 break-words hover:underline">{t.title}</Link>
                  <span className="text-small font-normal text-muted">{t.code}</span>
                </p>
                <p className="mt-1 text-small text-ink-2">{t.detail}. {t.budgetLine}.</p>
                {t.verdictWord && t.verdictReason && (
                  <p className="text-small text-ink-2">{t.verdictWord}: {t.verdictReason}<InfoTip className="ml-1" text="Вывод считает код по цифрам пробы и условию успеха, которое задано до запуска. ИИ его не меняет." label="Как считаем вывод" /></p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
                <StatusBadge tone={t.status === "Идёт" ? "progress" : "muted"} label={t.status} />
                {t.decisionHref && <Link href={t.decisionHref} className="link text-small">Решить в ленте</Link>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
