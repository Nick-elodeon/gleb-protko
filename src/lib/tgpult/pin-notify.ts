/** Уведомление в панели, когда PIN в Telegram закрыт после 5 ошибок (S13): человеку и владельцам. */
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../db";
import type { User } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { notify, deliverMany } from "../notify";
import { withTx } from "../mutate";
import { TZ } from "../time";
import { localeOf, tr } from "./strings";
import { PIN_LOCK_MINUTES } from "./pin";

export async function notifyPinLocked(user: Pick<User, "id" | "name">, until: Date): Promise<string[]> {
  const U = schema.users;
  const owners = await db().select({ id: U.id, locale: U.locale }).from(U).where(and(eq(U.role, "owner"), eq(U.active, true)));
  const [me] = await db().select({ id: U.id, locale: U.locale }).from(U).where(eq(U.id, user.id));
  const to = new Map<string, string>();
  for (const r of [...(me ? [me] : []), ...owners]) to.set(r.id, r.locale);
  const minuteKey = formatInTimeZone(until, TZ, "yyyyMMddHHmm");
  const ids: string[] = [];
  for (const [uid, locale] of to) {
    const L = localeOf({ locale });
    ids.push(...await withTx((tx) => notify(tx, {
      to: uid, kind: "security_alert", entity: null, actorId: "system",
      title: tr(L, "notif.pin.locked.title", { min: PIN_LOCK_MINUTES }), body: tr(L, "notif.pin.locked.body", { name: user.name || "—" }),
      actions: [{ key: "open", label: tr(L, "btn.open") }], dedupeKey: `pin_locked:${user.id}:${minuteKey}`,
    })));
  }
  await deliverMany(ids);
  return ids;
}
