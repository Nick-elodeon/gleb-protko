/**
 * «Версия 2» по комментарию: общий контракт обработчиков по видам карточек (03-spec §4.3, §7.2).
 * Обработчик делает две вещи: честно говорит, можно ли переделать карточку (`refusal`), и готовит новую версию (`prepare`):
 * вызов модели и пересчёт чисел кодом происходят ДО транзакции, запись — одной транзакцией в `reviseApproval`.
 * Пока обработчик не вернул годный результат, карточка остаётся как была.
 */
import type { Approval, ApprovalCheck, ApprovalRisk } from "@/lib/db/schema";
import type { Tx } from "@/lib/mutate";

export type ReviseCode = "not_supported" | "ai_unavailable" | "bad_answer" | "too_many" | "busy";

/** Что станет новой карточкой. Поля, которых нет, берутся из прежней карточки. */
export type RevisionPlan = {
  aiRunId: string | null;
  /** «Что изменено» одной фразой (в блоке «Было / Стало»). */
  changes: string;
  was: { title: string; text: string };
  now: { title: string; text: string };
  title: string;
  summary?: string;
  kind?: string;
  payload?: Record<string, unknown>;
  preview?: Record<string, unknown>;
  checks?: ApprovalCheck[];
  risk?: ApprovalRisk;
  amountCents?: number | null;
  why?: string;
  /** Отпечаток объекта после правки (карточка не станет «Устарела» из-за собственной правки). */
  entityVersion?: string | null;
  /** Запись в объект (пост, КП, рассылка, идеи плана) в той же транзакции, что и новая карточка. Возвращает новый отпечаток. */
  apply?: (tx: Tx) => Promise<string | null | undefined | void>;
};

export type PrepareOutcome = { ok: true; plan: RevisionPlan } | { ok: false; code: Exclude<ReviseCode, "too_many">; message: string };

export type RevisionHandler = {
  /** Виды, которые обрабатывает. */
  kinds: readonly string[];
  /** Почему версию 2 сделать нельзя (до вызова модели); null — можно. Текст для человека, без жаргона. */
  refusal(a: Approval): Promise<string | null>;
  prepare(a: Approval, comment: string): Promise<PrepareOutcome>;
};

export const refuse = (message: string): PrepareOutcome => ({ ok: false, code: "not_supported", message });
