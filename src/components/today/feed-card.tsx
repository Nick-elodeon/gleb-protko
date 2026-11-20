"use client";
import { useState } from "react";
import { DecisionCard } from "@/components/ui/decision-card";
import type { DecisionActionId, DecisionCardModel, DecisionPayload } from "@/lib/contracts";

/** «Было / Стало» версии 2 (03-spec §4.3): ваш комментарий, прежний текст и новый. Чистая разметка, без запросов. */
export function RevisionBlock({ r }: { r: NonNullable<DecisionCardModel["revision"]> }) {
  const was = r.was.text ?? r.was.title, now = r.now.text ?? r.now.title;
  return (
    <section aria-label={`Версия ${r.n}`} data-revision={r.n} className="space-y-2 px-5 py-3 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-line">
      <h4 className="text-body font-semibold text-ink">Версия {r.n}: переделано по вашему комментарию</h4>
      {r.comment && <p className="text-small text-muted">Вы написали: «{r.comment}»{r.changes ? ` · ${r.changes}` : ""}</p>}
      <dl className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-lg bg-surface-sunken p-3"><dt className="text-small font-medium text-muted">Было</dt><dd className="mt-1 whitespace-pre-line text-body text-ink-2">{was}</dd></div>
        <div className="rounded-lg bg-surface-sunken p-3"><dt className="text-small font-medium text-muted">Стало</dt><dd className="mt-1 whitespace-pre-line text-body text-ink">{now}</dd></div>
      </dl>
    </section>
  );
}

/** «Запомнить как правило: „…“? Да/Нет» (03-spec §7.2 п.3): правило о деньгах, клиентах или рекламе включается только вашим «Да». */
export function RuleOffer({ text, busy, onAnswer }: { text: string; busy?: boolean; onAnswer: (yes: boolean) => void }) {
  return (
    <section aria-label="Запомнить как правило" data-rule-offer className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-line">
      <p className="min-w-0 flex-1 basis-60 break-words text-body text-ink">Запомнить как правило: «{text}»?</p>
      <span className="inline-flex gap-2">
        <button type="button" className="btn-primary min-h-11 min-w-20" disabled={busy} onClick={() => onAnswer(true)}>Да</button>
        <button type="button" className="btn-ghost min-h-11 min-w-20" disabled={busy} onClick={() => onAnswer(false)}>Нет</button>
      </span>
    </section>
  );
}

/** Карточка ленты: `DecisionCard` (П1) плюс то, чего в ней нет: версия 2 и правило из комментария. Слоты в самой карточке запрошены у П1. */
export function FeedCardView({ model, onAction, onRule, busy }: {
  model: DecisionCardModel; onAction: (id: DecisionActionId, p?: DecisionPayload) => void; onRule: (lessonId: string, yes: boolean) => unknown; busy?: boolean;
}) {
  const [answered, setAnswered] = useState(false);
  const showRule = !!model.ruleOffer && !model.exec && !answered;
  return (
    <div>
      <DecisionCard model={model} onAction={onAction} />
      {((model.revision && !model.exec) || showRule) && (
        <div className="card -mt-2 rounded-t-none border-t-0">
          {model.revision && !model.exec && <RevisionBlock r={model.revision} />}
          {showRule && <RuleOffer text={model.ruleOffer!.text} busy={busy} onAnswer={(yes) => { setAnswered(true); void onRule(model.ruleOffer!.lessonId, yes); }} />}
        </div>
      )}
    </div>
  );
}
