import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Pass } from "../db/schema";
import { getSetting } from "../settings";
import { fmtMoney, toCents, centsToDecimal } from "../money";
import { ymd, parseRigaLocal, addRigaDays } from "../time";
import { recordPayment, type PaymentMethod } from "./payments";
import { recomputeContactStats, type Exec } from "./stats";

export class PassError extends Error {
  status = 422;
}

export type PassStatus = "active" | "ending" | "expired" | "used" | "cancelled";

export type PassView = {
  id: string;
  contactId: string;
  contactName?: string | null;
  title: string;
  /** null = unlimited */
  total: number | null;
  attended: number;
  /** sessions booked but not yet attended (they reserve the balance) */
  reserved: number;
  /** null = unlimited; never negative */
  remaining: number | null;
  /** YYYY-MM-DD or null */
  validUntil: string | null;
  daysLeft: number | null;
  priceCents: number;
  paidCents: number;
  status: PassStatus;
  createdAt: string;
};

export const PASS_STATUS_LABEL: Record<PassStatus, string> = {
  active: "Активен", ending: "Заканчивается", expired: "Истёк", used: "Использован", cancelled: "Отменён",
};

const DAY = 86_400_000;
/** "2026-11-20" -> number of days from today (Riga), negative when past. */
export function daysUntil(date: string, now = new Date()): number {
  const a = Date.parse(`${date}T00:00:00Z`), b = Date.parse(`${ymd(now)}T00:00:00Z`);
  return Math.round((a - b) / DAY);
}

/** Pure status rule (also used by tests). */
export function passStatus(p: { stored: string; total: number | null; remaining: number | null; validUntil: string | null }, now = new Date()): PassStatus {
  if (p.stored === "cancelled") return "cancelled";
  const left = p.validUntil ? daysUntil(p.validUntil, now) : null;
  if (left !== null && left < 0) return "expired";
  if (p.total !== null && p.remaining !== null && p.remaining <= 0) return "used";
  if ((p.remaining !== null && p.remaining <= 1) || (left !== null && left <= 14)) return "ending";
  return "active";
}

/** Sessions used / reserved by passes. Remaining is always computed here, never stored. */
export async function passUsage(ids: string[], excludeBookingId?: string, exec: Exec = db()): Promise<Map<string, { attended: number; reserved: number }>> {
  const out = new Map<string, { attended: number; reserved: number }>();
  if (!ids.length) return out;
  const b = schema.bookings;
  const rows = await exec.select({
    id: b.passId,
    attended: sql<number>`count(*) filter (where ${b.status} = 'attended')::int`,
    reserved: sql<number>`count(*) filter (where ${b.status} = 'booked')::int`,
  }).from(b).where(and(inArray(b.passId, ids), excludeBookingId ? sql`${b.id} <> ${excludeBookingId}` : undefined)).groupBy(b.passId);
  for (const r of rows) if (r.id) out.set(r.id, { attended: r.attended, reserved: r.reserved });
  return out;
}

async function toViews(rows: (Pass & { contactName?: string | null })[], now = new Date()): Promise<PassView[]> {
  const usage = await passUsage(rows.map((r) => r.id));
  const paid = new Map<string, number>();
  if (rows.length) {
    const p = schema.payments;
    const sums = await db().select({ id: p.passId, sum: sql<string>`coalesce(sum(${p.amount}),0)::text` }).from(p)
      .where(and(inArray(p.passId, rows.map((r) => r.id)), sql`${p.voidedAt} is null`)).groupBy(p.passId);
    for (const s of sums) if (s.id) paid.set(s.id, toCents(s.sum));
  }
  return rows.map((r) => {
    const u = usage.get(r.id) ?? { attended: 0, reserved: 0 };
    // 0029: a membership moved from Altegio keeps the remaining sessions of Altegio (its visits there are not panel bookings)
    const fromAltegio = r.altegioAbonementId != null && r.sessionsLeft != null;
    const remaining = fromAltegio ? Math.max(0, r.sessionsLeft! - u.reserved) : r.sessionsTotal === null ? null : Math.max(0, r.sessionsTotal - u.attended - u.reserved);
    const status = passStatus({ stored: r.status, total: r.sessionsTotal, remaining, validUntil: r.validUntil }, now);
    return {
      id: r.id, contactId: r.contactId, contactName: r.contactName, title: r.title, total: r.sessionsTotal, attended: fromAltegio && r.sessionsTotal != null ? Math.max(0, r.sessionsTotal - r.sessionsLeft!) : u.attended, reserved: u.reserved, remaining,
      validUntil: r.validUntil, daysLeft: r.validUntil ? daysUntil(r.validUntil, now) : null, priceCents: toCents(r.price), paidCents: paid.get(r.id) ?? 0,
      status, createdAt: r.createdAt.toISOString(),
    };
  });
}

export async function getPassView(id: string): Promise<PassView | null> {
  const [r] = await db().select({ p: schema.passes, name: schema.contacts.name }).from(schema.passes)
    .leftJoin(schema.contacts, eq(schema.contacts.id, schema.passes.contactId)).where(eq(schema.passes.id, id));
  if (!r) return null;
  return (await toViews([{ ...r.p, contactName: r.name }]))[0];
}

export async function listPasses(opts: { contactId?: string; limit?: number } = {}): Promise<PassView[]> {
  const rows = await db().select({ p: schema.passes, name: schema.contacts.name }).from(schema.passes)
    .leftJoin(schema.contacts, eq(schema.contacts.id, schema.passes.contactId))
    .where(opts.contactId ? eq(schema.passes.contactId, opts.contactId) : undefined)
    .orderBy(desc(schema.passes.createdAt)).limit(opts.limit ?? 300);
  return toViews(rows.map((r) => ({ ...r.p, contactName: r.name })));
}

/**
 * Can this pass take one more session starting at `startsAt`? Throws PassError with a readable reason.
 * `excludeBookingId`: the booking being moved/restored (it must not count against itself).
 */
export async function assertPassUsable(passId: string, contactId: string | null | undefined, startsAt: Date, excludeBookingId?: string, exec: Exec = db()): Promise<PassView> {
  const [row] = await exec.select().from(schema.passes).where(eq(schema.passes.id, passId));
  if (!row) throw new PassError("Абонемент не найден");
  if (contactId && row.contactId !== contactId) throw new PassError("Этот абонемент принадлежит другому клиенту");
  if (row.status === "cancelled") throw new PassError(`Абонемент «${row.title}» отменён`);
  if (row.validUntil) {
    const end = addRigaDays(parseRigaLocal(row.validUntil), 1); // valid through the end of validUntil
    if (startsAt >= end) {
      const [y, m, d] = row.validUntil.split("-");
      throw new PassError(`Абонемент «${row.title}» действует до ${d}.${m}.${y}: на эту дату использовать его нельзя. Продлите абонемент или выберите другой способ оплаты.`);
    }
  }
  if (row.sessionsTotal !== null) {
    const used = (await passUsage([passId], excludeBookingId, exec)).get(passId) ?? { attended: 0, reserved: 0 };
    if (used.attended + used.reserved >= row.sessionsTotal) {
      throw new PassError(`На абонементе «${row.title}» не осталось сеансов (${row.sessionsTotal} из ${row.sessionsTotal} использованы или забронированы). Отмените запись или продлите абонемент.`);
    }
  }
  return (await toViews([row]))[0];
}

/**
 * Run `fn` in a transaction that holds a row lock on the pass (`select … for update`): two bookings made at the same moment
 * on one pass are serialised, so the second one sees the first and cannot exceed the number of sessions.
 */
export async function withPassLock<T>(passId: string, fn: (tx: Exec) => Promise<T>): Promise<T> {
  return db().transaction(async (tx) => {
    await tx.select({ id: schema.passes.id }).from(schema.passes).where(eq(schema.passes.id, passId)).for("update");
    return fn(tx);
  });
}

export type SellPassInput = {
  /** Generated by the form: a double click returns the same pass. */
  id?: string;
  contactId: string;
  /** key from settings.polar.passTypes, or free title + sessions */
  typeKey?: string;
  title?: string;
  sessions?: number | null;
  /** YYYY-MM-DD; default today + validDays of the type */
  validUntil?: string | null;
  priceCents?: number;
  /** amount paid now (cents); 0 = pay later */
  paidCents?: number;
  method?: PaymentMethod;
  actor?: { id?: string | null; name?: string };
};

export async function sellPass(input: SellPassInput): Promise<{ pass: PassView; duplicate: boolean }> {
  const [contact] = await db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, input.contactId));
  if (!contact) throw new PassError("Клиент не найден");
  const types = await getSetting("polar.passTypes");
  const type = input.typeKey ? types.find((t) => t.key === input.typeKey) : undefined;
  if (input.typeKey && !type) throw new PassError("Такого типа абонемента нет в настройках расписания");
  const title = (input.title?.trim() || type?.title || "").slice(0, 120);
  if (!title) throw new PassError("Укажите название абонемента");
  const sessions = input.sessions === undefined ? (type?.sessions ?? null) : input.sessions;
  if (sessions !== null && (!Number.isInteger(sessions) || sessions < 1 || sessions > 500)) throw new PassError("Число сеансов — целое от 1 до 500");
  let validUntil = input.validUntil === undefined ? null : input.validUntil;
  if (validUntil === null && type && input.validUntil === undefined) validUntil = ymd(addRigaDays(new Date(), type.validDays));
  if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) throw new PassError("Дата «действует до» должна быть в формате ДД.ММ.ГГГГ");
  if (validUntil && daysUntil(validUntil) < 0) throw new PassError("Срок действия абонемента уже прошёл: выберите дату не раньше сегодняшней");
  const priceCents = input.priceCents ?? (type?.price != null ? Math.round(type.price * 100) : 0);
  const paidCents = input.paidCents ?? 0;
  if (priceCents < 0 || paidCents < 0) throw new PassError("Сумма не может быть отрицательной");
  if (paidCents > 100_000_000) throw new PassError("Слишком большая сумма: проверьте, нет ли лишних цифр");

  const id = input.id;
  if (id) {
    const [dup] = await db().select().from(schema.passes).where(eq(schema.passes.id, id));
    if (dup) return { pass: (await getPassView(id))!, duplicate: true };
  }
  const [row] = await db().insert(schema.passes).values({
    ...(id ? { id } : {}), contactId: contact.id, title, sessionsTotal: sessions, validUntil, price: centsToDecimal(priceCents), createdBy: input.actor?.id ?? null,
  }).onConflictDoNothing({ target: schema.passes.id }).returning();
  if (!row) return { pass: (await getPassView(id!))!, duplicate: true };
  await db().insert(schema.activities).values({
    contactId: contact.id, business: "polar", kind: "note", ref: `pass:${row.id}`, actor: input.actor?.name ?? "system",
    text: `Продан абонемент «${title}»${sessions ? `, ${sessions} сеансов` : ", безлимит"}${validUntil ? `, до ${validUntil.split("-").reverse().join(".")}` : ""}${priceCents ? `, ${fmtMoney(priceCents)}` : ""}`,
  });
  if (paidCents > 0) {
    await recordPayment({
      contactId: contact.id, business: "polar", passId: row.id, amountCents: paidCents, method: input.method ?? "cash", kind: "payment",
      note: `Абонемент «${title}»`, clientKey: `pass:${row.id}:sale`, actor: input.actor,
    });
  } else {
    await recomputeContactStats(contact.id);
  }
  return { pass: (await getPassView(row.id))!, duplicate: false };
}

export type ExtendInput = { id: string; validUntil?: string | null; addSessions?: number; actor?: { id?: string | null; name?: string } };

/** Renewal: push the end date and/or add sessions. The balance stays computed. */
export async function extendPass(input: ExtendInput): Promise<PassView> {
  const [row] = await db().select().from(schema.passes).where(eq(schema.passes.id, input.id));
  if (!row) throw new PassError("Абонемент не найден");
  if (row.status === "cancelled") throw new PassError("Отменённый абонемент продлить нельзя: продайте новый");
  const patch: Partial<Pass> = {};
  const notes: string[] = [];
  if (input.validUntil) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil)) throw new PassError("Дата должна быть в формате ДД.ММ.ГГГГ");
    if (daysUntil(input.validUntil) < 0) throw new PassError("Новая дата уже прошла: выберите дату не раньше сегодняшней");
    if (row.validUntil && input.validUntil <= row.validUntil) throw new PassError("Новая дата должна быть позже текущей: абонемент действует до " + row.validUntil.split("-").reverse().join("."));
    patch.validUntil = input.validUntil;
    notes.push(`до ${input.validUntil.split("-").reverse().join(".")}`);
  }
  if (input.addSessions) {
    if (row.sessionsTotal === null) throw new PassError("У безлимитного абонемента нет числа сеансов");
    if (!Number.isInteger(input.addSessions) || input.addSessions < 1 || input.addSessions > 500) throw new PassError("Добавить можно от 1 до 500 сеансов");
    patch.sessionsTotal = row.sessionsTotal + input.addSessions;
    notes.push(`+${input.addSessions} сеансов`);
  }
  if (!notes.length) throw new PassError("Укажите новую дату или число сеансов для продления");
  await db().update(schema.passes).set(patch).where(eq(schema.passes.id, row.id));
  await db().insert(schema.activities).values({
    contactId: row.contactId, business: "polar", kind: "note", ref: `pass:${row.id}`, actor: input.actor?.name ?? "system", text: `Абонемент «${row.title}» продлён: ${notes.join(", ")}`,
  });
  return (await getPassView(row.id))!;
}

export async function cancelPass(id: string, actor?: { id?: string | null; name?: string }): Promise<PassView> {
  const [row] = await db().select().from(schema.passes).where(eq(schema.passes.id, id));
  if (!row) throw new PassError("Абонемент не найден");
  const used = (await passUsage([id])).get(id);
  if (used?.reserved) throw new PassError(`На этом абонементе есть ещё не проведённые записи (${used.reserved}). Сначала отмените или перенесите их.`);
  await db().update(schema.passes).set({ status: "cancelled" }).where(eq(schema.passes.id, id));
  await db().insert(schema.activities).values({ contactId: row.contactId, business: "polar", kind: "note", ref: `pass:${id}`, actor: actor?.name ?? "system", text: `Абонемент «${row.title}» отменён` });
  return (await getPassView(id))!;
}

/** Passes a contact can book with right now (for the booking form). */
export async function usablePasses(contactId: string): Promise<PassView[]> {
  return (await listPasses({ contactId })).filter((p) => p.status === "active" || p.status === "ending");
}
