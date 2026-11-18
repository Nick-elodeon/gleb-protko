/**
 * Message texts of the nine marketing notifications (pure). Rules: one plain sentence first, then facts; no jargon; at most one
 * button row. Dangerous actions (resume, apply, kill switch) are never a Telegram button: they become «Открыть в панели» (step-up
 * happens in the panel). Telegram buttons are limited to «✓ Видел», «Отложить» (reversible) and, for the protection (M4), «Игнор 24 ч»,
 * «Верно / Ложная», «Оставить на паузе» — none of them moves money.
 */
import type { NotificationAction, NotificationKind } from "../../db/schema";
import type { Business } from "../../db/schema";
import { BIZ } from "../../scope";
import { fmtMoney } from "../../money";

export type Rendered = { kind: NotificationKind; title: string; body: string; actions: NotificationAction[]; href: string };

export const MK_SEEN = "mk_seen";
export const MK_SNOOZE = "mk_snooze";
const OPEN: NotificationAction = { key: "open", label: "Открыть в кабинете" };
const PANEL: NotificationAction = { key: "open", label: "Открыть в панели" };
const SEEN: NotificationAction = { key: MK_SEEN, label: "✓ Видел" };
const SNOOZE: NotificationAction = { key: MK_SNOOZE, label: "Отложить на 3 дня" };

const bizName = (b: Business) => BIZ[b]?.name ?? b;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A Telegram button that would change money or state is replaced by a panel link. */
export const DANGEROUS_ACTIONS = ["pause", "resume", "apply", "stop_all", "budget", "launch"] as const;
export function stepUp(actions: NotificationAction[]): NotificationAction[] {
  const dangerous = actions.some((a) => (DANGEROUS_ACTIONS as readonly string[]).includes(a.key));
  const safe = actions.filter((a) => !(DANGEROUS_ACTIONS as readonly string[]).includes(a.key) && a.key !== "open");
  return dangerous ? [PANEL, ...safe] : actions;
}

export type CardLine = { title: string; objectName?: string; urgent?: boolean; effect?: { lowCents: number; highCents: number } | null };

/** Type 4: at most three lines per business; more are counted, not listed. */
export function recommendations(business: Business, cards: CardLine[], opts: { total?: number } = {}): Rendered | null {
  if (!cards.length) return null;
  const top = cards.slice(0, 3);
  const total = opts.total ?? cards.length;
  const lines = top.map((c, i) => `${i + 1}. ${cut(c.title, 90)}${c.objectName ? ` (${cut(c.objectName, 40)})` : ""}${c.effect ? ` · ${fmtMoney(c.effect.lowCents)}–${fmtMoney(c.effect.highCents)}` : ""}`);
  if (total > top.length) lines.push(`И ещё ${total - top.length} в кабинете.`);
  return { kind: "mkt_recommend", title: `${bizName(business)}: ${top.length === 1 ? "одна рекомендация" : `${top.length} рекомендации`} на сегодня`, body: lines.join("\n"), actions: [OPEN, SNOOZE], href: "/marketing/assistant" };
}

export function attention(business: Business, text: string): Rendered {
  return { kind: "mkt_attention", title: `${bizName(business)}: нужно ваше внимание`, body: cut(text, 220), actions: [OPEN, SEEN], href: "/marketing" };
}

/** Type 1 about competitors (M5-5): what changed in the ad block of the hot keywords. Informs only: the button opens the competitors screen, nothing is switched in a cabinet. */
export function competitorsAttention(business: Business, lines: string[], opts: { total?: number } = {}): Rendered {
  const top = lines.slice(0, 3).map((l, i) => `${i + 1}. ${cut(l, 110)}`);
  const total = opts.total ?? lines.length;
  if (total > top.length) top.push(`И ещё ${total - top.length} на экране «Конкуренты».`);
  return { kind: "mkt_attention", title: `${bizName(business)}: в выдаче по вашим ключам изменилось`, body: top.join("\n"), actions: [{ key: "open", label: "Открыть «Конкуренты»" }, SEEN], href: "/marketing/competitors" };
}

export function alarm(business: Business, campaign: string, text: string): Rendered {
  return { kind: "mkt_alarm", title: `${bizName(business)}: тревога по расходам`, body: `${cut(campaign, 60)}: ${cut(text, 200)}`, actions: stepUp([{ key: "pause", label: "Приостановить" }, SEEN]), href: "/ads" };
}

export function autopause(business: Business, campaign: string, reason: string): Rendered {
  return { kind: "mkt_autopause", title: `${bizName(business)}: кампания остановлена правилом`, body: `${cut(campaign, 60)}. Причина: ${cut(reason, 180)}`, actions: stepUp([{ key: "resume", label: "Включить" }, SEEN]), href: "/ads" };
}

export function result(business: Business, text: string): Rendered {
  return { kind: "mkt_result", title: `${bizName(business)}: что вышло из вашего решения`, body: cut(text, 260), actions: [OPEN, SEEN], href: "/marketing/assistant" };
}

export type ConnectionProblem = "token_expiring" | "token_broken" | "no_link" | "bot_api";
export function connection(business: Business | null, platform: string, problem: ConnectionProblem, o: { daysLeft?: number } = {}): Rendered {
  const who = business ? bizName(business) : "Маркетинг";
  const body = problem === "token_expiring"
    ? `Доступ к ${platform} истекает через ${o.daysLeft ?? "несколько"} ${o.daysLeft === 1 ? "день" : "дн."}. Продлите его, иначе данные перестанут обновляться.`
    : problem === "token_broken"
      ? `Доступ к ${platform} недействителен или отозван: данные не обновляются. Откройте «Маркетинг → Подключения» и введите токен заново.`
    : problem === "no_link"
      ? `Нет связи с ${platform}: данные не обновляются. Проверьте подключение в настройках.`
      : "Бот не отвечает на запросы Telegram. Материалы от команды могут не доходить.";
  return { kind: "mkt_connection", title: `${who}: сбой подключения`, body, actions: [PANEL], href: "/settings/integrations" };
}

export function killswitch(business: Business | null, by: string, count: number): Rendered {
  return { kind: "mkt_killswitch", title: `${business ? bizName(business) : "Вся реклама"}: нажат выключатель`, body: `${cut(by, 40)} остановил(а) рекламу: ${count} ${count === 1 ? "кампания" : "кампаний"}. Включить обратно можно только в панели.`, actions: [PANEL], href: "/ads" };
}

/** Type 8: the reply of the materials bot (a pool-lane template; the lane calls it). */
export function poolBot(text: string, o: { count?: number; needsReview?: boolean } = {}): Rendered {
  const head = o.count ? `Принято материалов: ${o.count}.` : "Материал принят.";
  return { kind: "mkt_pool_bot", title: head, body: `${cut(text, 200)}${o.needsReview ? "\nНужна проверка людей на кадре перед использованием." : ""}`, actions: [OPEN], href: "/marketing/pool" };
}

export function weekly(business: Business, o: { spendCents: number; leads: number; cards: number }): Rendered {
  return { kind: "mkt_weekly", title: `${bizName(business)}: неделя в цифрах`, body: `Потрачено ${fmtMoney(o.spendCents)}, заявок ${o.leads}. Рекомендаций в работе: ${o.cards}.`, actions: [OPEN, SEEN], href: "/marketing" };
}

// ------------------------------------------------------------------ M3: cabinet actions

const platformName = (p: string) => (p === "google" ? "Google" : p === "meta" ? "Meta" : p);

/** A write without an answer (critic P1-2): never repeated by itself; a person checks the cabinet. Type 6 (critical: money). */
export function unknownOutcome(business: Business | null, platform: string, objectName: string): Rendered {
  const who = business ? bizName(business) : "Маркетинг";
  return {
    kind: "mkt_connection", title: `${who} · ${platformName(platform)}: результат изменения неизвестен`,
    body: `«${cut(objectName, 60)}»: кабинет не ответил на изменение. Мы НЕ повторяем его сами. Проверьте объект в кабинете или нажмите «Перечитать» в панели.`,
    actions: [PANEL], href: "/marketing/assistant?v=log",
  };
}

/**
 * Type 5 «Результат применённого» (M3-9): 3 and 7 days after. «Вернуть как было» is never a Telegram button (it brings spend back):
 * the message opens the panel.
 */
export function resultFollowUp(business: Business, o: { objectName: string; platform: string; days: 3 | 7; verdict: "better" | "worse" | "unclear" | "too_little_data"; line: string }): Rendered {
  const head = o.verdict === "better" ? "стало лучше" : o.verdict === "worse" ? "стало хуже" : o.verdict === "too_little_data" ? "пока мало данных" : "разницы не видно";
  const tail = o.verdict === "worse" ? "\nМожно вернуть как было — в панели, с подтверждением." : "";
  return {
    kind: "mkt_result", title: `${bizName(business)} · ${platformName(o.platform)} «${cut(o.objectName, 40)}»: через ${o.days} дн. ${head}`,
    body: `${cut(o.line, 220)}${tail}`, actions: [o.verdict === "worse" ? PANEL : OPEN, SEEN], href: "/marketing/assistant?v=log",
  };
}

/** Type 9 «Недельная сводка + бриф недели» (M3-9): the text was checked (numbers ⊂ facts) before it gets here. */
export function weeklyReport(business: Business, text: string, o: { shootRequest?: string | null } = {}): Rendered {
  const shoot = o.shootRequest ? `\n\nСнять на неделе: ${cut(o.shootRequest, 200)}` : "";
  return { kind: "mkt_weekly", title: `${bizName(business)}: неделя в рекламе`, body: `${cut(text, 700)}${shoot}`, actions: [OPEN, SEEN], href: "/marketing/assistant?v=weekly" };
}

// ------------------------------------------------------------------ M4: budget protection (types 1, 2, 3, 7)

/** Protection buttons (safe: no money moves). `pr_keep` keeps an autopause (a pause is the safe direction, P0-4). */
export const PR_IGNORE = "mk_pr_ignore";
export const PR_TRUE = "mk_pr_true";
export const PR_FALSE = "mk_pr_false";
export const PR_KEEP = "mk_pr_keep";

/** Type 1 «Внимание»: ONE silent message per business and day with every open line (the digest, never at night). */
export function protectAttention(business: Business, lines: string[]): Rendered {
  const top = lines.slice(0, 5).map((l) => `• ${cut(l, 150)}`);
  if (lines.length > top.length) top.push(`И ещё ${lines.length - top.length} в панели.`);
  return { kind: "mkt_attention", title: `${bizName(business)}: защита бюджета — на что посмотреть`, body: top.join("\n"), actions: [PANEL, SEEN], href: "/marketing/protect" };
}

/** Type 2 «Тревога»: one sentence + facts; pause buttons open the panel (a timed pause brings spend back later: panel + code). */
export function protectAlarm(business: Business, o: { platform: string; campaign: string; spendWindow: string; hours: number; signs: string[]; loss: string | null; quiet?: boolean }): Rendered {
  const body = [`За ${o.hours} ч ${o.spendWindow}, заявок 0.`, `Признаки: ${o.signs.slice(0, 3).map((s) => cut(s, 60)).join("; ")}.`, o.loss ? `Если не остановить, до конца дня уйдёт ещё ≈ ${o.loss}.` : ""].filter(Boolean).join("\n");
  return {
    kind: o.quiet ? "mkt_attention" : "mkt_alarm", title: `${bizName(business)}: тревога · ${platformName(o.platform)} «${cut(o.campaign, 40)}»`, body,
    actions: stepUp([{ key: "pause", label: "Пауза 4 ч" }, { key: PR_IGNORE, label: "Игнор 24 ч" }, { key: PR_FALSE, label: "Ложная" }]), href: "/marketing/protect",
  };
}

/** Type 3 «Автопауза»: what, until when, «Оставить на паузе» (safe) — returning spend is only in the panel. */
export function protectAutopause(business: Business, o: { platform: string; campaign: string; until: string; reason: string }): Rendered {
  return {
    kind: "mkt_autopause", title: `${bizName(business)}: кампания на паузе до ${o.until}`,
    body: `${platformName(o.platform)} «${cut(o.campaign, 50)}». Причина: ${cut(o.reason, 160)}\nЕсли ничего не делать, в ${o.until} она включится сама (если по ней ничего не меняли).`,
    actions: stepUp([{ key: PR_KEEP, label: "Оставить на паузе" }, { key: "resume", label: "Вернуть сейчас" }, { key: PR_TRUE, label: "Верно" }]), href: "/marketing/protect",
  };
}

/** Type 7 for the emergency stop with its numbers (who, what, how many paused, what did not answer). */
export function emergencyStop(business: Business | null, o: { by: string; reason: string; paused: number; unknown: number; pauseAll: boolean }): Rendered {
  const head = o.pauseAll ? `остановил(а) рекламу: на паузе ${o.paused}${o.unknown ? `, без ответа кабинета ${o.unknown} (проверьте вручную)` : ""}` : "включил(а) аварийный стоп: изменения в кабинетах, кроме пауз, заблокированы";
  return { kind: "mkt_killswitch", title: `${business ? bizName(business) : "Вся реклама"}: аварийный стоп`, body: `${cut(o.by, 40)} ${head}. Причина: ${cut(o.reason, 120)}. Снять стоп может владелец в панели.`, actions: [PANEL], href: "/marketing/protect" };
}
