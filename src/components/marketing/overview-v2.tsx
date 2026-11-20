import Link from "next/link";
import type { ReactNode } from "react";
import clsx from "clsx";
import type { Overview } from "@/lib/marketing/summary";
import type { AdsHeadline } from "@/lib/numbers";
import { adsVerdict, headlineCells } from "@/lib/marketing/verdict";
import { Num } from "@/components/ui/num";
import { InfoTip } from "@/components/ui/info-tip";
import { EmptyState } from "@/components/ui/empty-state";
import { CardBody } from "./card-view";

export const SUMMARY_TIP = "Заявки с рекламы — это люди из вашей CRM с меткой рекламы, а не счёт кабинетов Meta и Google. Цену заявки показываем от 5 заявок. Данные рекламы обновляются утром, сегодняшний день не входит.";

const DOT = { ok: "text-ok-text", warn: "text-warn-text", neutral: "text-muted" } as const;

/**
 * «Итог» рекламы для владельца (`ui.owner_v2`): одна фраза-вердикт, строка «потрачено → заявки с рекламы» (число, период, источник),
 * карточки решений. Всё остальное (путь до денег, динамика, каналы, контент, лишние чипы) свёрнуто в «Подробнее». Жёлтых плашек нет.
 */
export function OverviewV2({ data, headline, now, targetCents = null, detail, extras }: {
  data: Overview; headline: AdsHeadline | null; now: Date; targetCents?: number | null;
  /** Содержимое «Подробнее»: бизнесы, контент, защита (готовые узлы из `OverviewView`). */
  detail: ReactNode; extras?: ReactNode;
}) {
  const showChip = data.scope === "all";
  const verdict = headline ? adsVerdict(headline, { targetCents }) : null;
  const cells = headline ? headlineCells(headline, now) : [];
  return (
    <div className="space-y-4">
      <section aria-label="Итог рекламы" className="card space-y-4 p-4 sm:p-5">
        {verdict ? (
          <h2 className="text-title font-semibold" data-testid="ads-verdict">
            <span aria-hidden className={clsx("mr-2", DOT[verdict.tone])}>●</span>{verdict.text}
            <InfoTip className="ml-1" text={SUMMARY_TIP} label="Как считаем" />
          </h2>
        ) : (
          <EmptyState bare kind="first" title="Реклама ещё не загружена" text="Расход появится после загрузки отчёта из Ads Manager или подключения кабинета." action={<Link href="/ads" className="btn-primary">Загрузить отчёт</Link>} />
        )}
        {cells.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr_1fr] sm:items-start" data-testid="ads-numbers-line">
            <Num n={cells[0].n} size="display" />
            <span aria-hidden className="hidden pt-2 text-title text-muted sm:block">→</span>
            <Num n={cells[1].n} size="display" />
            <div>
              <Num n={cells[2].n} size="display" />
              {cells[2].note && <p className="mt-1 text-small text-muted">{cells[2].note}</p>}
            </div>
          </div>
        )}
      </section>

      {data.decisions && (
        <section aria-label="Решения" className="space-y-2">
          <h2 className="h2">Что решить</h2>
          {data.decisions.cards.length === 0
            ? <p className="card p-4 text-small text-muted">Сегодня решать нечего: правила ничего не нашли.</p>
            : data.decisions.cards.map((c) => <CardBody key={c.id} c={c} compact showBiz={showChip} />)}
          {data.decisions.total > data.decisions.cards.length && <p className="text-small text-muted">Ещё {data.decisions.total - data.decisions.cards.length} ждут решения: они появятся здесь по мере готовности.</p>}
        </section>
      )}

      <details className="card p-4" data-testid="ads-details">
        <summary className="cursor-pointer text-body font-semibold">Подробнее</summary>
        <div className="mt-4 space-y-4">
          {extras}
          {data.banners.length > 0 && (
            <ul className="space-y-1 text-small text-ink-2" aria-label="Что требует внимания">
              {data.banners.map((b, i) => (
                <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-stone-2/50 px-3 py-2">
                  <span>{b.text}</span>{b.href && <Link href={b.href} className="link">{b.hrefLabel ?? "Открыть"}</Link>}
                </li>
              ))}
            </ul>
          )}
          {detail}
        </div>
      </details>
    </div>
  );
}
