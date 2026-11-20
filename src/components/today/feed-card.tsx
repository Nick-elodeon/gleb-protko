"use client";
import { DecisionCard } from "@/components/ui/decision-card";
import type { DecisionActionId, DecisionCardModel, DecisionPayload } from "@/lib/contracts";

/** Карточка ленты: общая `DecisionCard` сама рисует «Было / Стало», «Запомнить как правило?» и «Другой формат». */
export function FeedCardView({ model, onAction, onRule, busy }: {
  model: DecisionCardModel; onAction: (id: DecisionActionId, p?: DecisionPayload) => void; onRule: (lessonId: string, yes: boolean) => unknown; busy?: boolean;
}) {
  return <DecisionCard model={model} onAction={onAction} onRule={onRule} busy={busy} />;
}
