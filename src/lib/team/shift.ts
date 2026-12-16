/**
 * «На смене» (16.12): кому можно отдать новую заявку. Отпуск и выходные человека — из «Команды».
 *
 * TODO(team): агент «team» добавляет рабочие часы и отпуск сотрудника в «Команде». Пока их нет, здесь минимальная версия на
 * настройке `team.shifts` (строка таблицы `settings`, без бизнеса): `{ [userId]: { hours?: WeekHours, vacations?: [{ from, to }] } }`
 * (даты отпуска — «ГГГГ-ММ-ДД» по Риге, включительно). Нет своих часов — человек работает по часам своего бизнеса
 * (`inbox_routing.hours`). Когда данные «Команды» появятся, заменить `loadShift` на чтение оттуда; сигнатура `isOnShift` не меняется.
 */
import { formatInTimeZone } from "date-fns-tz";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, WeekHours } from "../db/schema";
import { TZ } from "../time";
import { closesAt, hasHours, isOpenAt } from "../crm/working-hours";
import { routingSettings } from "../crm/routing";

export type ShiftInfo = { hours?: WeekHours; vacations?: { from: string; to: string }[] };

async function loadShift(userId: string): Promise<ShiftInfo | null> {
  const rows = (await db().execute(sql`select value from settings where key = 'team.shifts' and business is null limit 1`)) as unknown as { value: unknown }[];
  const all = rows[0]?.value;
  if (!all || typeof all !== "object") return null;
  const v = (all as Record<string, unknown>)[userId];
  return v && typeof v === "object" ? (v as ShiftInfo) : null;
}

const onVacation = (s: ShiftInfo | null, at: Date) => {
  const day = formatInTimeZone(at, TZ, "yyyy-MM-dd");
  return (s?.vacations ?? []).some((v) => v.from <= day && day <= v.to);
};

/** Часы человека: свои из «Команды», иначе часы его бизнеса (первого из списка, для кого задан `business` — этого). */
async function hoursOf(userId: string, business?: Business | null): Promise<{ hours: WeekHours; shift: ShiftInfo | null } | null> {
  const [u] = await db().select({ active: schema.users.active, businesses: schema.users.businesses }).from(schema.users).where(eq(schema.users.id, userId));
  if (!u || !u.active) return null;
  const shift = await loadShift(userId);
  if (shift?.hours && hasHours(shift.hours)) return { hours: shift.hours, shift };
  const biz = business ?? u.businesses[0] ?? "homestory";
  return { hours: (await routingSettings(biz)).hours, shift };
}

/** Работает ли человек в момент `at`: активен, не в отпуске и сейчас его рабочие часы. */
export async function isOnShift(userId: string, at: Date = new Date(), business?: Business | null): Promise<boolean> {
  const h = await hoursOf(userId, business);
  if (!h) return false;
  if (onVacation(h.shift, at)) return false;
  return isOpenAt(at, h.hours);
}

/** «на смене до 18:00» / null — для подписи в карточке. */
export async function shiftEndsAt(userId: string, at: Date = new Date(), business?: Business | null): Promise<string | null> {
  const h = await hoursOf(userId, business);
  if (!h || onVacation(h.shift, at)) return null;
  return closesAt(at, h.hours);
}

/** Состояние смены человека для подписи (их полная версия в «Команде» заменит эту). */
export async function shiftState(userId: string, at: Date = new Date(), business?: Business | null): Promise<{ onShift: boolean; endsAt: string | null }> {
  const on = await isOnShift(userId, at, business);
  return { onShift: on, endsAt: on ? await shiftEndsAt(userId, at, business) : null };
}

/** Активные люди бизнеса (и владельцы), которые сейчас на смене. */
export async function onShiftUsers(business: Business, at: Date = new Date()): Promise<string[]> {
  const rows = await db().select({ id: schema.users.id, role: schema.users.role, businesses: schema.users.businesses }).from(schema.users).where(eq(schema.users.active, true));
  const out: string[] = [];
  for (const u of rows) if ((u.role === "owner" || u.businesses.includes(business)) && u.role !== "viewer" && await isOnShift(u.id, at, business)) out.push(u.id);
  return out;
}
