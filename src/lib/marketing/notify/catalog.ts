/**
 * Telegram notification catalog «Маркетинг» (MARKETING-PLAN M1-10; 12-ux-screens §6). Nine types, each one a `NotificationKind`:
 * the existing notify() / deliverTelegram() carry them, so quiet hours, the mode and the hourly digest work as for every other kind.
 * Critical types (2, 3, 6, 7) bypass quiet hours and the mode, and cannot be switched off in Profile.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db";
import type { NotificationKind } from "../../db/schema";
import { CRITICAL_KINDS } from "../../notify/telegram";

export type MktNotifyType = { n: number; kind: NotificationKind; type: string; label: string; hint: string; critical: boolean };

const T = (n: number, kind: NotificationKind, label: string, hint: string): MktNotifyType => ({ n, kind, type: `marketing.${kind.slice(4)}`, label, hint, critical: CRITICAL_KINDS.includes(kind) });

export const MKT_NOTIFY_TYPES: MktNotifyType[] = [
  T(1, "mkt_attention", "Нужно ваше внимание", "Одна строка о том, что требует решения сегодня."),
  T(2, "mkt_alarm", "Тревога по расходам", "Расход выше потолка или аномальный всплеск. Приходит всегда."),
  T(3, "mkt_autopause", "Сработала автопауза", "Кампания остановлена по вашему правилу. Приходит всегда."),
  T(4, "mkt_recommend", "Утренние рекомендации", "До трёх карточек на бизнес, один раз в день после 07:30."),
  T(5, "mkt_result", "Итог принятого решения", "Что изменилось после вашего решения через 7 дней."),
  T(6, "mkt_connection", "Сбой подключения", "Токен истекает, нет связи с платформой. Приходит всегда."),
  T(7, "mkt_killswitch", "Выключатель", "Рекламу остановили кнопкой «Стоп всё». Приходит всегда."),
  T(8, "mkt_pool_bot", "Бот материалов", "Ответы бота на присланные фото и видео."),
  T(9, "mkt_weekly", "Недельная сводка", "Понедельник утром: что было и что делать."),
];

export const MKT_KINDS = MKT_NOTIFY_TYPES.map((t) => t.kind);
export const isMktKind = (k: string): k is NotificationKind => (MKT_KINDS as string[]).includes(k);
export const typeOf = (kind: NotificationKind) => MKT_NOTIFY_TYPES.find((t) => t.kind === kind);
export const isCriticalKind = (kind: NotificationKind) => CRITICAL_KINDS.includes(kind);

/** Is this type on for the user? Critical ones always are; the others follow the row in `marketing_notify_prefs` (default: on). */
export async function prefEnabled(userId: string, kind: NotificationKind): Promise<boolean> {
  const t = typeOf(kind);
  if (!t) return true;
  if (t.critical) return true;
  const [row] = await db().select().from(schema.marketingNotifyPrefs).where(and(eq(schema.marketingNotifyPrefs.userId, userId), eq(schema.marketingNotifyPrefs.type, t.type)));
  return row ? row.enabled : true;
}

export async function listPrefs(userId: string): Promise<(MktNotifyType & { enabled: boolean })[]> {
  const rows = await db().select().from(schema.marketingNotifyPrefs).where(eq(schema.marketingNotifyPrefs.userId, userId));
  const by = new Map(rows.map((r) => [r.type, r.enabled]));
  return MKT_NOTIFY_TYPES.map((t) => ({ ...t, enabled: t.critical ? true : by.get(t.type) ?? true }));
}

export async function setPref(userId: string, type: string, enabled: boolean): Promise<void> {
  const t = MKT_NOTIFY_TYPES.find((x) => x.type === type);
  if (!t) throw new (await import("../../crm/errors")).UserError("Неизвестный тип уведомления.", 422);
  if (t.critical && !enabled) throw new (await import("../../crm/errors")).UserError("Это уведомление нельзя отключить: оно о деньгах и остановках.", 422);
  await db().insert(schema.marketingNotifyPrefs).values({ userId, type, enabled, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [schema.marketingNotifyPrefs.userId, schema.marketingNotifyPrefs.type], set: { enabled, updatedAt: new Date() } });
}
