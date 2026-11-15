/**
 * Записи Polar для карточек (Sheet записи из карточки клиента): те же поля, что у дня записей (`bookingsForDay`),
 * но по произвольному фильтру. Только сервер.
 */
import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { toCents } from "@/lib/money";
import { bookingEnd, bookingResourceKey, polarConfig, type BookingMeta } from "@/lib/crm/bookings";
import { listPasses } from "@/lib/crm/passes";
import { attachHealth } from "@/lib/health/booking-badges";
import type { BookingCardData } from "./types";

export async function bookingCards(where: SQL | undefined, opts: { limit?: number; newestFirst?: boolean } = {}): Promise<BookingCardData[]> {
  const cfg = await polarConfig();
  const b = schema.bookings;
  const raw = await db().select({ b, name: schema.contacts.name, phone: schema.contacts.phone }).from(b)
    .leftJoin(schema.contacts, eq(schema.contacts.id, b.contactId)).where(where)
    .orderBy(opts.newestFirst ? desc(b.startsAt) : asc(b.startsAt)).limit(opts.limit ?? 50);
  if (!raw.length) return [];
  const ids = raw.map((r) => r.b.id);
  const paid = new Map<string, number>();
  for (const s of await db().select({ id: schema.payments.bookingId, s: sql<string>`coalesce(sum(amount),0)::text` }).from(schema.payments)
    .where(and(inArray(schema.payments.bookingId, ids), sql`voided_at is null`)).groupBy(schema.payments.bookingId)) if (s.id) paid.set(s.id, toCents(s.s));
  const cids = [...new Set(raw.map((r) => r.b.contactId).filter(Boolean))] as string[];
  const passLeft = new Map<string, number | null>();
  if (raw.some((r) => r.b.passId)) for (const cid of cids) for (const p of await listPasses({ contactId: cid })) passLeft.set(p.id, p.remaining);
  const noShows = new Map<string, number>();
  if (cids.length) {
    const first = raw.reduce((m, r) => (r.b.startsAt < m ? r.b.startsAt : m), raw[0].b.startsAt);
    for (const n of await db().select({ id: b.contactId, n: sql<number>`count(*)::int` }).from(b).where(and(inArray(b.contactId, cids), eq(b.status, "no_show"), lt(b.startsAt, first))).groupBy(b.contactId)) if (n.id) noShows.set(n.id, n.n);
  }
  return attachHealth(raw.map(({ b: x, name, phone }) => {
    const m = (x.raw ?? {}) as BookingMeta;
    return {
      id: x.id, startsAt: x.startsAt.toISOString(), endsAt: bookingEnd(x, cfg).toISOString(), status: x.status, origin: x.origin, serviceTitle: x.serviceTitle,
      resourceKey: bookingResourceKey(x, cfg.resources), guests: x.guests, isFirstVisit: x.isFirstVisit, contactId: x.contactId, name, phone,
      payMode: m.payMode ?? null, note: m.note ?? "", passLeft: x.passId ? passLeft.get(x.passId) ?? null : null, hasPass: !!x.passId,
      paidCents: paid.get(x.id) ?? 0, expectCents: m.expectCents ?? (x.origin === "altegio" ? toCents(x.amount) : 0),
      priorNoShows: x.contactId ? noShows.get(x.contactId) ?? 0 : 0, cancelReason: m.cancelReason ?? "",
    };
  }));
}

export const contactBookings = (contactId: string, limit = 20) => bookingCards(eq(schema.bookings.contactId, contactId), { limit, newestFirst: true });
