/** Уведомления в панели про PIN в Telegram (S13): блокировка после 5 ошибок и сброс после подбора — человеку и владельцам. */
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../db";
import type { User } from "../db/schema";
import { and, eq } from "drizzle-orm";
import type { Locale } from "@/i18n";
import { notify, deliverMany } from "../notify";
import { withTx } from "../mutate";
import { TZ } from "../time";
import { localeOf, tr } from "./strings";
import { PIN_LOCK_MINUTES } from "./pin";

/** «15 мин», «1 ч», «24 ч» на языке получателя. */
export const pinLockDuration = (L: Locale, minutes: number): string =>
  minutes % 60 === 0 ? tr(L, "pin.dur.hours", { n: minutes / 60 }) : tr(L, "pin.dur.minutes", { n: minutes });

async function recipients(userId: string): Promise<Map<string, string>> {
  const U = schema.users;
  const owners = await db().select({ id: U.id, locale: U.locale }).from(U).where(and(eq(U.role, "owner"), eq(U.active, true)));
  const [me] = await db().select({ id: U.id, locale: U.locale }).from(U).where(eq(U.id, userId));
  const to = new Map<string, string>();
  for (const r of [...(me ? [me] : []), ...owners]) to.set(r.id, r.locale);
  return to;
}

export async function notifyPinLocked(user: Pick<User, "id" | "name">, until: Date, minutes: number = PIN_LOCK_MINUTES): Promise<string[]> {
  const minuteKey = formatInTimeZone(until, TZ, "yyyyMMddHHmm");
  const ids: string[] = [];
  for (const [uid, locale] of await recipients(user.id)) {
    const L = localeOf({ locale });
    ids.push(...await withTx((tx) => notify(tx, {
      to: uid, kind: "security_alert", entity: null, actorId: "system",
      title: tr(L, "notif.pin.locked.title", { dur: pinLockDuration(L, minutes) }), body: tr(L, "notif.pin.locked.body", { name: user.name || "—" }),
      actions: [{ key: "open", label: tr(L, "btn.open") }], dedupeKey: `pin_locked:${user.id}:${minuteKey}`,
    })));
  }
  await deliverMany(ids);
  return ids;
}

/** PIN снят после трёх блокировок подряд: владельцы (и сам человек) получают «PIN сброшен из-за подбора». */
export async function notifyPinReset(user: Pick<User, "id" | "name">, now = new Date()): Promise<string[]> {
  const ids: string[] = [];
  for (const [uid, locale] of await recipients(user.id)) {
    const L = localeOf({ locale });
    ids.push(...await withTx((tx) => notify(tx, {
      to: uid, kind: "security_alert", entity: null, actorId: "system",
      title: tr(L, "notif.pin.reset.title"), body: tr(L, "notif.pin.reset.body", { name: user.name || "—" }),
      actions: [{ key: "open", label: tr(L, "btn.open") }], dedupeKey: `pin_reset:${user.id}:${formatInTimeZone(now, TZ, "yyyyMMddHHmm")}`,
    })));
  }
  await deliverMany(ids);
  return ids;
}
