/**
 * «Сделать сейчас» на главной владельца: ОДНО самое важное следующее действие из реальных данных.
 * 1) первая карточка ленты «Ждут вас» (та же лента, что в OwnerToday: buildTodayFeed уже в порядке ранга) → глагол + ссылка прямо на неё;
 * 2) лента пуста → «Загрузить видео».
 * Чистая функция: никаких запросов, всё приходит готовым.
 */
export type NextActionCard = {
  approvalId: string;
  model: { kind: string; type: string; title: string; yesHref?: string; manualPrimary?: { label: string; href: string } };
};

export type NextAction =
  | { kind: "decision"; title: string; labelKey: string; label?: string; href: string; more: number }
  | { kind: "video"; href: string; more: 0 };

/** Ключ глагола кнопки по виду решения; пусто = общий «Открыть и решить». */
export function actionVerbKey(kind: string): string {
  if (kind === "post.publish") return "today.next.approvePost";
  if (kind === "content.plan") return "today.next.approvePlan";
  if (kind === "message.send" || kind === "inbox.first_reply") return "today.next.reply";
  if (kind === "quote.send" || kind === "quote.draft") return "today.next.quote";
  if (kind === "campaign.send") return "today.next.campaign";
  if (kind.startsWith("task.")) return "today.next.task";
  if (kind.startsWith("payment") || kind.startsWith("finance")) return "today.next.payment";
  return "today.next.decide";
}

/** `total` — число «Ждут вас» из шапки (не меньше числа карточек); `more` = сколько ещё дел, кроме показанного. */
export function pickNextAction(cards: readonly NextActionCard[], total?: number): NextAction {
  const first = cards[0];
  if (!first) return { kind: "video", href: "/content/video", more: 0 };
  const n = Math.max(total ?? 0, cards.length);
  const m = first.model;
  const href = m.yesHref ?? m.manualPrimary?.href ?? `/?open=${first.approvalId}`;
  return { kind: "decision", title: m.title, labelKey: actionVerbKey(m.kind), href, more: Math.max(0, n - 1) };
}
