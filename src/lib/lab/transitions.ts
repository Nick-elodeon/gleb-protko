/**
 * Machine of transitions (SPEC §4.7). Pure: `checkTransition()` answers «можно ли» with a Russian reason that the UI shows
 * as a toast. The service writes only what this function lets through.
 *
 *   hypothesis → plan      approval `lab.hypotheses` or «Принять» by a person with authority
 *   plan       → running   approval `lab.launch` (criterion of success and a long enough term are required)
 *   running    → result    the term is over, or «Завершить досрочно» with a reason
 *   result     → decision  approval `lab.report` (a report with the code's verdict exists)
 *   decision   → closed    approval `lab.decision` + «Применить»
 *   any open   → cancelled with a reason
 */
import type { LabItem } from "../db/schema";
import { LAB_APPROVAL, STEP_LABEL, type ExperimentData, type LabApprovalKind, DECISION_LABEL, type DecisionKind } from "./types";
import type { VerdictMetric } from "./verdict";

export type Target = "plan" | "running" | "result" | "decision" | "closed" | "cancelled";

export type TransitionCtx = {
  item: Pick<LabItem, "kind" | "step" | "endsAt" | "verdict">;
  data: ExperimentData;
  metric: VerdictMetric | null;
  now: Date;
  /** A draft report exists (written by code + words), awaiting acceptance. */
  hasReport: boolean;
  decision: DecisionKind | null;
  reason?: string | null;
};

export type TransitionCheck =
  | { ok: true; approval: LabApprovalKind | null; why?: string }
  | { ok: false; reason: string };

const NEXT: Record<string, Target | undefined> = { hypothesis: "plan", plan: "running", running: "result", result: "decision", decision: "closed" };
const no = (reason: string): TransitionCheck => ({ ok: false, reason });
const filled = (s: string | null | undefined) => !!s && s.trim().length > 0;

export function checkTransition(to: Target, c: TransitionCtx): TransitionCheck {
  const { item, data } = c;
  if (item.kind !== "experiment") {
    return no(item.kind === "idea"
      ? "Идея — ещё не эксперимент. Сначала «Сформулировать гипотезы»: из идеи получится 1–3 гипотезы."
      : "Знание не меняет шаг: оно уже сохранено.");
  }
  if (item.step === "closed" || item.step === "cancelled") return no(`Эксперимент уже ${item.step === "closed" ? "закрыт" : "отменён"}: шаг не меняется. Если идея жива, заведите новую гипотезу.`);

  if (to === "cancelled") {
    if (!filled(c.reason) || (c.reason ?? "").trim().length < 3) return no("Укажите причину отмены: она попадёт в историю и в знания.");
    return { ok: true, approval: null };
  }
  const want = NEXT[item.step];
  if (to !== want) {
    if (to === "plan" && item.step !== "hypothesis") return no(`Шаг «План» уже пройден: сейчас «${STEP_LABEL[item.step]}».`);
    return no(`Нельзя перескочить: после шага «${STEP_LABEL[item.step]}» идёт «${STEP_LABEL[want ?? ""] ?? "—"}».`);
  }

  switch (to) {
    case "plan": {
      if (![data.if, data.then, data.because].every(filled)) return no("Заполните «Если… то… потому что…»: без этого гипотезу не проверить.");
      if (!c.metric) return no("Выберите метрику из каталога: по ней считается результат.");
      return { ok: true, approval: LAB_APPROVAL.hypotheses };
    }
    case "running": {
      if (!c.metric) return no("Выберите метрику из каталога: по ней считается результат.");
      if (!data.success_rule) return no("Сначала решение заранее: при каком числе считаем успехом. Пустым тест не запускается.");
      if (!data.duration_days) return no("Укажите срок теста в днях.");
      if (data.duration_days < c.metric.min_days) {
        return no(`Для метрики «${c.metric.label}» нужно не меньше ${c.metric.min_days} дн: раньше вердикт невозможен. Увеличьте срок.`);
      }
      const money = (data.budget_cents ?? 0) > 0 || data.touches_price;
      return { ok: true, approval: LAB_APPROVAL.launch, why: money ? "в тесте деньги, цена или оффер" : undefined };
    }
    case "result": {
      const over = !!item.endsAt && c.now.getTime() >= item.endsAt.getTime();
      if (!over && (c.reason ?? "").trim().length < 3) {
        return no("Срок теста ещё не вышел. Чтобы завершить раньше, укажите причину: вердикт до минимума всё равно будет «Пока неясно».");
      }
      return { ok: true, approval: null };
    }
    case "decision": {
      if (!c.hasReport) return no("Сначала нужен итог: отчёт с вердиктом. Соберите его на вкладке «Итог и решение».");
      return { ok: true, approval: LAB_APPROVAL.report };
    }
    case "closed": {
      if (!c.decision) return no("Сначала выберите решение: масштабировать, доработать или убрать.");
      if (c.decision === "scale" && item.verdict !== "works") {
        return no(`«${DECISION_LABEL.scale}» можно только при вердикте «Работает». Сейчас: «${item.verdict === "doesnt" ? "Не работает" : item.verdict === "no_data" ? "Данные не пришли" : "Пока неясно"}». Выберите «${DECISION_LABEL.iterate}» или «${DECISION_LABEL.kill}».`);
      }
      return { ok: true, approval: LAB_APPROVAL.decision };
    }
  }
}

/** Idea transitions: new/triaged → merged | rejected | done; hypotheses are made by `formulate`, not by dragging. */
export function checkIdeaMove(step: string, to: "merged" | "rejected" | "done" | "triaged", reason?: string | null): TransitionCheck {
  if (step === "merged" || step === "rejected" || step === "done") return no(`Идея уже «${STEP_LABEL[step].toLowerCase()}»: шаг не меняется.`);
  if (to === "rejected" && (reason ?? "").trim().length < 3) return no("Укажите, почему идею отклоняем: так мы не вернёмся к ней зря.");
  return { ok: true, approval: null };
}
