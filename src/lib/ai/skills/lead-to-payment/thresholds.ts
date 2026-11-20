/**
 * Заявка → оплата (01-ai-autonomy P8). Сроки стадий — `PIPELINES[].stages[].slaDays` (crm/constants.ts), здесь не дублируются.
 * Денежные пороги «только через Да» — `APPROVAL_POLICY_DEFAULTS` (approvals/policy.ts): те же значения.
 */
export const thresholds = {
  /** КП без ответа: напоминание через столько дней (процесс hs.quote_followup). */
  quoteFollowupDays: 3,
  /** Клиент открыл КП столько раз за двое суток без ответа → позвонить (процесс hs.quote_hot). */
  quoteHotOpens: 3,
  /** Долг: напоминание через столько дней (процесс money.debt_reminder). */
  debtReminderDays: 3,
  /** КП дороже этой суммы — только через «Да», центы. */
  quoteApprovalCents: 150_000,
  /** То же в евро — для текста скилла. */
  quoteApprovalEur: 1500,
  /** Скидка больше этого процента — только через «Да». */
  discountApprovalPct: 10,
  /** Напоминаний клиенту подряд без ответа — потом звонок или пауза. */
  maxRemindersInRow: 2,
} as const;
