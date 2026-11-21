/**
 * Ранжирование и фильтры ленты решений (03-spec §4.3, «Ранжирование и лимит»). Чистые функции: тесты `feed-rank`.
 *
 *   порядок = сумма × вес риска × срочность, срочность = 1 / (часы до срока); при равенстве первыми деньги;
 *   на виду 5 (телефон 3), остальное «Ещё N ждут»; дубли склеены по объекту; карточка с невыполнимым условием в ленту не попадает.
 */
import type { ApprovalView } from "@/lib/approvals/views";
import { decisionNeeds2fa as sensitiveKind } from "@/lib/auth/danger";
import { t as tl } from "@/i18n";

export const VISIBLE_DESKTOP = 5;
export const VISIBLE_PHONE = 3;

export const RISK_WEIGHT: Record<ApprovalView["risk"], number> = { low: 1, medium: 2, high: 4 };
/** Нижняя граница «суммы», чтобы карточка без денег тоже получала порядок по риску и сроку: 1 €. */
const MIN_AMOUNT_CENTS = 100;
/** Срок не задан: считаем, что время есть (неделя). */
const NO_DEADLINE_HOURS = 168;
const MIN_HOURS = 0.25;

/** Деньги и клиенты выше остального (03-spec §4.3): при равных сумме, риске и сроке такая карточка идёт раньше. */
export const KIND_WEIGHT: Partial<Record<ApprovalView["effect"], number>> = { money: 2, client_message: 1.5 };

type Rankable = Pick<ApprovalView, "amountCents" | "risk" | "expiresAt" | "createdAt"> & { effect?: ApprovalView["effect"] };

export const hoursLeft = (expiresAt: string | null, now: Date): number =>
  expiresAt ? Math.max(MIN_HOURS, (new Date(expiresAt).getTime() - now.getTime()) / 3_600_000) : NO_DEADLINE_HOURS;

export function rankScore(v: Rankable, now: Date): number {
  return Math.max(v.amountCents ?? 0, MIN_AMOUNT_CENTS) * RISK_WEIGHT[v.risk] * (v.effect ? KIND_WEIGHT[v.effect] ?? 1 : 1) * (1 / hoursLeft(v.expiresAt, now));
}

export function rankFeed<T extends Rankable>(items: T[], now: Date): T[] {
  return items.map((v) => ({ v, s: rankScore(v, now) })).sort((a, b) => {
    if (b.s !== a.s) return b.s - a.s;
    const am = (a.v.amountCents ?? 0) > 0, bm = (b.v.amountCents ?? 0) > 0;
    if (am !== bm) return am ? -1 : 1; // при равенстве первыми идут деньги
    return (a.v.expiresAt ? new Date(a.v.expiresAt).getTime() : Infinity) - (b.v.expiresAt ? new Date(b.v.expiresAt).getTime() : Infinity)
      || new Date(b.v.createdAt).getTime() - new Date(a.v.createdAt).getTime();
  }).map((x) => x.v);
}

/** Один объект (например, один пост) — одна карточка: остаётся первая в порядке ранга. Вызывать после `rankFeed`. */
export function dedupeByEntity<T extends { entity: { type: string; id: string } | null; kind: string }>(items: T[]): { kept: T[]; dropped: number } {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const i of items) {
    const key = i.entity ? `${i.kind}:${i.entity.type}:${i.entity.id}` : null;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    kept.push(i);
  }
  return { kept, dropped: items.length - kept.length };
}

/** Обязательные условия карточки: пока не выполнены, решать нечего («✗ Файлы готовы (0)»). Остальные проверки (качество, линтер) показываются на карточке. */
const MANDATORY = /^(Файлы готовы|Подпись заполнена|Все позиции с ценой|Есть получатели|Текст заполнен)/;

/** Название невыполненного обязательного условия, либо null. */
export function unmetRequirement(v: Pick<ApprovalView, "checks">): string | null {
  const c = v.checks.find((x) => !x.ok && MANDATORY.test(x.label));
  return c ? c.label : null;
}

/** Понятная причина для строки «не готово». */
export function unmetReason(label: string): string {
  if (/^Файлы готовы/.test(label)) return "нет файлов";
  if (/^Подпись заполнена/.test(label)) return "нет подписи";
  if (/^Все позиции с ценой/.test(label)) return "не у всех позиций есть цена";
  if (/^Есть получатели/.test(label)) return "нет получателей";
  if (/^Текст заполнен/.test(label)) return "нет текста";
  return label;
}

export type Chip = "money" | "clients" | "content" | "ads" | "other";
/** Метка категории на карточке решения: на языке текущего запроса. */
export const chipLabel = (c: Exclude<Chip, "other">): string =>
  c === "money" ? tl("decisions.rank.chip.money") : c === "clients" ? tl("decisions.rank.chip.clients") : c === "content" ? tl("decisions.rank.chip.content") : tl("decisions.rank.chip.ads");

export function chipOf(v: Pick<ApprovalView, "kind" | "effect">): Chip {
  if (v.effect === "ads") return "ads";
  if (v.effect === "money") return "money";
  if (v.effect === "client_message") return "clients";
  if (v.effect === "publish" || v.effect === "internal" || v.effect === "internal_reversible") return /^(content|lab|ai|post|idea)\./.test(v.kind) || v.kind === "quote.draft" ? (v.kind === "quote.draft" ? "clients" : "content") : "other";
  return "other";
}

/** Решения, которые принимаются в полной карточке (`/?open=`), а не одной кнопкой в ленте: данные клиента, закрытие месяца, реклама, уровни ИИ. */
export const opensFullCard = (kind: string): boolean => kind.startsWith("data.") || kind === "month.close" || sensitiveKind(kind);
