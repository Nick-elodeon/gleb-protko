import Link from "next/link";
import type { MarketingInsightItem } from "@/lib/db/schema";
import type { InsightsViewData } from "@/lib/marketing/insights/view";
import { CHANNEL_LABEL, PARAM_LABEL, PRIORITY_LABEL, VERDICT_LABEL, type Channel, type HypothesisBody, type IdeaBody, type ParamKey, type Verdict } from "@/lib/marketing/insights/types";
import { Pill, type Tone } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { ItemActions, RefreshInsights } from "./insights-actions";

const VERDICT_TONE: Record<Verdict, Tone> = { good: "ok", watch: "warn", bad: "bad", unknown: "neutral" };
const PRIORITY_TONE = { high: "bad", medium: "warn", low: "neutral" } as const;
const HYP_STATUS = { new: "Новая", testing: "Проверяется", confirmed: "Подтвердилась", rejected: "Не подтвердилась" } as const;
const IDEA_STATUS = { new: "Новая", testing: "В работе", confirmed: "Сделано", rejected: "Отклонена" } as const;
const fmtDay = (d: string) => d.slice(5).split("-").reverse().join(".");
const fmtWhen = (iso: string) => new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Riga", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const chLabel = (c: string) => CHANNEL_LABEL[c as Channel] ?? c;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <p className="text-sm"><span className="text-muted">{label}: </span>{children}</p>;
}

export function ItemCard({ it, canDecide, showBiz }: { it: MarketingInsightItem; canDecide: boolean; showBiz: boolean }) {
  const isHyp = it.kind === "hypothesis";
  const b = it.body as unknown as Partial<HypothesisBody & IdeaBody>;
  const status = (isHyp ? HYP_STATUS : IDEA_STATUS)[it.status];
  return (
    <li className="card space-y-1.5 p-3" aria-label={it.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 text-sm font-semibold">{it.title}</h4>
        {showBiz && it.business && <Pill tone="neutral">{it.business === "polar" ? "Polar" : "HomeStory"}</Pill>}
        <Pill tone="neutral">{chLabel(it.channel)}</Pill>
        <Pill tone={PRIORITY_TONE[it.priority]}>{PRIORITY_LABEL[it.priority]} приоритет</Pill>
        <Pill tone={it.status === "confirmed" ? "ok" : it.status === "rejected" ? "neutral" : it.status === "testing" ? "neutral" : "warn"}>{status}</Pill>
      </div>
      {isHyp && b.hypothesis && <p className="text-sm">{b.hypothesis}</p>}
      {b.why && <Field label="Почему (по цифрам)">{b.why}</Field>}
      {!isHyp && b.what && <Field label="Что сделать">{b.what}</Field>}
      {isHyp && <>
        {b.howToTest && <Field label="Как проверить">{b.howToTest}</Field>}
        {b.metric && <Field label="Метрика">{b.metric}</Field>}
        {b.expectedEffect && <Field label="Ожидаемый эффект">{b.expectedEffect}</Field>}
        <Field label="Срок и бюджет теста">{b.durationDays} дн., {b.budgetEur ? `до ${b.budgetEur} €` : "без дополнительных денег"}</Field>
      </>}
      {it.note && <Field label="Заметка">{it.note}</Field>}
      {it.labItemId && <p className="text-xs text-muted">Идея добавлена в <Link className="underline" href="/lab">Лабораторию</Link>.</p>}
      {canDecide ? <ItemActions id={it.id} status={it.status} kind={it.kind} /> : null}
    </li>
  );
}

function Group({ title, items, canDecide, showBiz, open = true }: { title: string; items: MarketingInsightItem[]; canDecide: boolean; showBiz: boolean; open?: boolean }) {
  if (!items.length) return null;
  return (
    <details open={open} className="group">
      <summary className="cursor-pointer text-sm font-semibold">{title} ({items.length})</summary>
      <ul className="mt-2 space-y-2">{items.map((it) => <ItemCard key={it.id} it={it} canDecide={canDecide} showBiz={showBiz} />)}</ul>
    </details>
  );
}

/**
 * The one place of the AI analysis in «Маркетинг → Обзор»: the summary of the period, every parameter against the previous period and the
 * targets, ideas and hypotheses with the owner's decision. `compact` (channel pages): only the ideas and hypotheses of that channel.
 */
export function InsightsPanel({ data, compact = false, channelTitle }: { data: InsightsViewData; compact?: boolean; channelTitle?: string }) {
  const a = data.analysis;
  const ideas = data.items.filter((i) => i.kind === "idea"), hyps = data.items.filter((i) => i.kind === "hypothesis");
  const by = (list: MarketingInsightItem[], st: string) => list.filter((i) => i.status === st);
  const showBiz = data.scope === "all";
  const empty = !a && data.items.length === 0;
  const title = compact ? `Идеи и гипотезы${channelTitle ? `: ${channelTitle}` : ""}` : "ИИ-анализ";
  const noKey = !data.aiReady;
  return (
    <section aria-label={title} className="card space-y-4 p-4" data-testid="insights-panel">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="h2">{title}</h2>
          {a && !compact && <p className="text-xs text-muted">Период {fmtDay(a.periodFrom)} — {fmtDay(a.periodTo)} ({a.days} дн.) против такого же прошлого. Обновлено {fmtWhen(a.createdAt)}, {a.trigger === "schedule" ? "утренний расчёт" : "по кнопке"}; {a.mode === "ai" ? "текст написал ИИ" : "текст по правилам из ваших цифр"}.</p>}
        </div>
        {data.canRefresh && !compact && <RefreshInsights scope={data.scope} days={a?.days ?? 14} />}
        {compact && <Link href="/marketing" className="btn-ghost">Открыть полный анализ</Link>}
      </div>

      {!compact && (noKey || (a && a.mode === "rules" && a.note)) && (
        <p role="note" className="rounded-lg bg-warn/10 px-3 py-2 text-sm">
          {noKey ? "ИИ не подключён: анализ строится по правилам из ваших цифр. " : `${a?.note} `}
          {noKey && <>Ключ добавляется в «<Link className="underline" href="/autopilot/ai">Автопилот → ИИ и бюджет</Link>».</>}
        </p>
      )}

      {empty && (
        <EmptyState bare type="first" title="Анализ ещё не строился" text={data.canRefresh ? "Нажмите «Обновить анализ»: он возьмёт цифры рекламы, контента и CRM за период и предложит идеи и гипотезы. Утром он считается сам." : "Анализ считается каждое утро. Если он не появился, данных для него пока нет."} action={data.canRefresh ? <RefreshInsights scope={data.scope} days={14} /> : undefined} />
      )}

      {a && !compact && (
        <>
          <p className="text-sm leading-relaxed" data-testid="insights-summary">{a.summary.summary}</p>
          {a.summary.params.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm font-semibold">Каждый показатель отдельно ({a.summary.params.length})</summary>
              <ul className="mt-2 divide-y divide-line">
                {a.summary.params.map((p) => (
                  <li key={p.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                    <span className="w-48 shrink-0 font-semibold">{PARAM_LABEL[p.key as ParamKey] ?? p.key}</span>
                    <Pill tone={VERDICT_TONE[p.verdict]}>{VERDICT_LABEL[p.verdict]}</Pill>
                    <span className="min-w-0 flex-1 basis-60 text-muted">{p.comment}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {(a || data.items.length > 0) && (
        <div className="space-y-4">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Гипотезы для проверки</h3>
            {hyps.length === 0 && <p className="text-sm text-muted">Пока нет: появятся, когда в цифрах найдётся, что проверять.</p>}
            <Group title="Новые" items={by(hyps, "new")} canDecide={data.canDecide} showBiz={showBiz} />
            <Group title="Проверяются" items={by(hyps, "testing")} canDecide={data.canDecide} showBiz={showBiz} />
            <Group title="Подтвердились" items={by(hyps, "confirmed")} canDecide={data.canDecide} showBiz={showBiz} open={false} />
            <Group title="Не подтвердились или отклонены" items={by(hyps, "rejected")} canDecide={data.canDecide} showBiz={showBiz} open={false} />
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Идеи улучшений</h3>
            {ideas.length === 0 && <p className="text-sm text-muted">Пока нет идей.</p>}
            <Group title="Новые" items={by(ideas, "new")} canDecide={data.canDecide} showBiz={showBiz} />
            <Group title="В работе" items={by(ideas, "testing")} canDecide={data.canDecide} showBiz={showBiz} />
            <Group title="Сделано" items={by(ideas, "confirmed")} canDecide={data.canDecide} showBiz={showBiz} open={false} />
            <Group title="Отклонены" items={by(ideas, "rejected")} canDecide={data.canDecide} showBiz={showBiz} open={false} />
          </div>
        </div>
      )}
      <p className="text-xs text-muted">ИИ видит только суммы и счётчики: без имён клиентов, переписки и данных о здоровье. Он ничего не меняет в рекламных кабинетах: решения и действия остаются за вами.</p>
    </section>
  );
}
