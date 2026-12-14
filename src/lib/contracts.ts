/**
 * Контракты между пакетами пересборки (03-spec §10.0). Сигнатуры заморожены на волну 1.
 * Создаёт П3; `Num`/`OwnerLine` — П4 (`lib/numbers`), `AiStatus` — П5, `StopState` — П6.
 * Здесь только типы: никакого кода и никаких импортов из components.
 */
import type { Business } from "@/lib/db/schema";

export type { Num, OwnerLine } from "@/lib/numbers";

/**
 * Что делает действие вне панели. Решает, можно ли вносить его в пакет «Одобрить безопасные» (§4.4):
 * только `internal` и `internal_reversible`; всё остальное (и любой новый вид по умолчанию) идёт по одному.
 */
export type KindEffect =
  | "internal"             // черновик, план, задача: наружу ничего не уходит
  | "internal_reversible"  // внутреннее изменение, которое можно откатить
  | "client_message"       // сообщение, КП, рассылка: клиент получит
  | "publish"              // публикация в соцсеть
  | "ads"                  // изменение рекламы
  | "money"                // деньги, скидки, возвраты, закрытие месяца
  | "data"                 // данные клиента
  | "rule";                // изменение уровня автономии ИИ
export const KIND_EFFECTS: KindEffect[] = ["internal", "internal_reversible", "client_message", "publish", "ads", "money", "data", "rule"];

/** Что стало с карточкой после «Да» (§4.3). Вычисляется в `lib/approvals/exec-state.ts`, в базе не хранится. */
export type ExecState =
  | "undo_window" | "scheduled" | "needs_manual" | "done" | "done_irreversible"
  | "failed" | "cancelled" | "rejected" | "expired" | "stale";
export const EXEC_STATES: ExecState[] = ["undo_window", "scheduled", "needs_manual", "done", "done_irreversible", "failed", "cancelled", "rejected", "expired", "stale"];

export type DecisionRisk = "good" | "warn" | "bad";
export type DecisionType = "yesno" | "manual";
export type DecisionActionId =
  | "yes" | "other_format" | "no" | "comment" | "details"
  | "done" | "handoff" | "not_needed"
  | "undo" | "rollback" | "retry" | "do_myself" | "requeue"
  | "open" | "snooze" | "mute_kind" | "auto_level";
export type DecisionPayload = { reason?: string; text?: string };

/** Сколько версий карточки ИИ делает по комментариям (03-spec §4.3); `approvals/revise.ts` держит тот же предел. */
export const CARD_MAX_VERSION = 5;

export type CardRevision = {
  /** Номер версии: 2, 3… */
  n: number;
  was: { title: string; text?: string };
  now: { title: string; text?: string };
  /** Ваш комментарий, по которому ИИ переделал. */
  comment: string;
  /** Что изменилось, одной фразой. */
  changes?: string;
};

/** Модель карточки с готовыми строками: форматирование времени и текстов остаётся у сервера (П3). */
export type DecisionCardModel = {
  id: string;
  kind: string;
  type: DecisionType;
  business: Business | "all";
  /** Тема: «Контент», «Реклама». */
  topic: string;
  source: { kind: "ai" | "rule" | "human"; name?: string };
  /** ≤90 знаков: глагол реального эффекта + объект + число/время. */
  title: string;
  preview?: { imageUrls?: string[]; text?: string; caption?: string };
  /** Внешний текст (сообщение клиента, название кампании): только цитатой, ≤200 знаков, без ссылок. */
  external?: { label: string; text: string };
  /** Polar: текст клиента не показываем. */
  externalHidden?: boolean;
  effect: string;
  undo: string;
  why?: string;
  whyMore?: string;
  /** Текст «?» рядом с «Что будет». */
  effectMore?: string;
  amountCents?: number;
  risk: DecisionRisk;
  /** Round 9: why a «warn» card asks to look carefully («пост увидят подписчики»). */
  riskWhy?: string;
  /** Round 9: what «Нет» does on this card («Не публиковать» for a post). */
  noLabel?: string;
  /** Round 9: the post also stands in the calendar of «План»: «Открыть в календаре». */
  calendarHref?: string;
  /** Готовая строка срока: «ответ до завтра 18:00». */
  deadlineLabel?: string;
  /** Честный глагол на «Да» (describe.ts): «Опубликовать в Instagram завтра 12:00». */
  yesLabel?: string;
  /** Round 3: «Да» opens a page instead of deciding here (a post: its «Когда выпустить?» window with the post's own channels). */
  yesHref?: string;
  /** Тип manual: главное действие-ссылка. */
  manualPrimary?: { label: string; href: string };
  /** Кнопка «Другой формат» (только для yesno, если есть вариант). */
  altLabel?: string;
  canRollback?: boolean;
  /** «Версия 2»: что было и что стало после вашего комментария (§4.3). */
  revision?: CardRevision;
  /** «Запомнить как правило: „…“? Да/Нет»: правило из комментария, ждёт ответа (§7.2). */
  ruleOffer?: { lessonId: string; text: string };
  /** Куда ведёт «Другой формат» (студия с теми же фото). */
  altHref?: string;
  openHref?: string;
  openLabel?: string;
  exec?: { state: ExecState; /** Точный текст с временем; иначе берём типовой. */ text?: string };
};

/** Статус ИИ для шапки (§4.1): источник — `getAiStatus()` (П5). */
export type { AiStatus } from "@/lib/ai/status";

/** Состояние «Стоп всё» (§4.1): источник — `lib/stop` (П6). */
export type { StopState } from "@/lib/stop";
