/**
 * «Откуда узнали?» (M1-8): one chip per booking (Polar), order (HomeStory measure) or deal. Until `lead_attribution.self_reported_source`
 * exists (M0-6) the answer lives in `lead_how_found`. Whoever may edit the entity may answer; the answer is audited.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { HowFoundEntity } from "../db/schema";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { NotFound, UserError } from "../crm/errors";
import { mutate, userActor, withTx } from "../mutate";
import { chipByKey, HOW_FOUND_CHIPS } from "./attribution-normalize";

const T = schema.leadHowFound;
export const HOW_FOUND_ENTITIES: HowFoundEntity[] = ["booking", "order", "deal"];

async function owner(entityType: HowFoundEntity, id: string): Promise<{ business: Business; contactId: string | null }> {
  if (entityType === "booking") { const [r] = await db().select({ c: schema.bookings.contactId }).from(schema.bookings).where(eq(schema.bookings.id, id)); if (r) return { business: "polar", contactId: r.c }; /* bookings exist only for Polar */ }
  if (entityType === "order") { const [r] = await db().select({ c: schema.orders.contactId }).from(schema.orders).where(eq(schema.orders.id, id)); if (r) return { business: "homestory", contactId: r.c }; /* orders exist only for HomeStory */ }
  if (entityType === "deal") { const [r] = await db().select({ b: schema.deals.business, c: schema.deals.contactId }).from(schema.deals).where(eq(schema.deals.id, id)); if (r) return { business: r.b, contactId: r.c }; }
  throw new NotFound("Запись не найдена.");
}

export async function getHowFound(s: Session, entityType: HowFoundEntity, entityId: string): Promise<{ source: string | null; setAt: Date | null; chips: { key: string; label: string }[] }> {
  const o = await owner(entityType, entityId);
  assertCan(s, "entity.read", { type: entityType, business: o.business });
  const [row] = await db().select().from(T).where(and(eq(T.entityType, entityType), eq(T.entityId, entityId)));
  return { source: row?.source ?? null, setAt: row?.setAt ?? null, chips: HOW_FOUND_CHIPS[o.business].map(({ key, label }) => ({ key, label })) };
}

/** `source: null` clears the answer. */
export async function setHowFound(s: Session, entityType: HowFoundEntity, entityId: string, source: string | null): Promise<void> {
  if (!HOW_FOUND_ENTITIES.includes(entityType)) throw new UserError("Неизвестный тип записи.", 422);
  const o = await owner(entityType, entityId);
  assertCan(s, "entity.write", { type: entityType, business: o.business }, "Ответ записывает тот, кто может редактировать запись.");
  if (source !== null && !HOW_FOUND_CHIPS[o.business].some((c) => c.key === source)) throw new UserError("Такого варианта нет в списке.", 422);
  await withTx(async (tx) => {
    const [cur] = await tx.select().from(T).where(and(eq(T.entityType, entityType), eq(T.entityId, entityId)));
    if ((cur?.source ?? null) === source) return;
    if (source === null) await tx.delete(T).where(and(eq(T.entityType, entityType), eq(T.entityId, entityId)));
    else await tx.insert(T).values({ business: o.business, entityType, entityId, source, setBy: s.userId, setAt: new Date() })
      .onConflictDoUpdate({ target: [T.entityType, T.entityId], set: { source, setBy: s.userId, setAt: new Date() } });
    await mutate(tx, { entityType, entityId, actor: userActor(s.userId), changes: { how_found: [cur?.source ?? null, source] } });
  });
}

/** Latest declared chip per contact of a business, from all three kinds of records. Used by the sources table. */
export async function declaredByContact(business: Business): Promise<Map<string, string>> {
  const rows = await db().select().from(T).where(eq(T.business, business));
  const out = new Map<string, { key: string; at: Date }>();
  const by = (type: HowFoundEntity) => rows.filter((r) => r.entityType === type);
  const put = (contactId: string | null, r: (typeof rows)[number]) => { if (!contactId) return; const p = out.get(contactId); if (!p || p.at < r.setAt) out.set(contactId, { key: r.source, at: r.setAt }); };
  const bk = by("booking"), od = by("order"), dl = by("deal");
  if (bk.length) for (const r of await db().select({ id: schema.bookings.id, c: schema.bookings.contactId }).from(schema.bookings).where(inArray(schema.bookings.id, bk.map((x) => x.entityId)))) put(r.c, bk.find((x) => x.entityId === r.id)!);
  if (od.length) for (const r of await db().select({ id: schema.orders.id, c: schema.orders.contactId }).from(schema.orders).where(inArray(schema.orders.id, od.map((x) => x.entityId)))) put(r.c, od.find((x) => x.entityId === r.id)!);
  if (dl.length) for (const r of await db().select({ id: schema.deals.id, c: schema.deals.contactId }).from(schema.deals).where(inArray(schema.deals.id, dl.map((x) => x.entityId)))) put(r.c, dl.find((x) => x.entityId === r.id)!);
  return new Map([...out].filter(([, v]) => chipByKey(v.key)).map(([k, v]) => [k, v.key]));
}
