/** Данные для карточки заявки в диалоге и для «Передать другому» (серверная часть экрана «Входящие»). */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, InboxLeadStatus } from "../db/schema";
import { leadOfConversation } from "./leads";
import { kindsOfDeal, listServices, serviceName } from "./services";
import { isOnShift, shiftEndsAt } from "../team/shift";

export type LeadCardView = {
  dealId: string; status: InboxLeadStatus; business: Business; serviceKey: string | null; serviceName: string | null;
  productKinds: string[]; notLeadReason: string | null; healthFlag: boolean; confidence: number | null; suggestedBy: string | null;
  owner: { id: string; name: string } | null; ownerReason: string; dealTitle: string;
};

export type Person = { id: string; name: string; onShift: boolean; shiftEnd: string | null; openDeals: number };

export async function leadCardView(conversationId: string): Promise<LeadCardView | null> {
  const lead = await leadOfConversation(conversationId);
  if (!lead) return null;
  const [deal] = await db().select().from(schema.deals).where(eq(schema.deals.id, lead.dealId));
  if (!deal) return null;
  const services = await listServices([lead.business]);
  const svc = services.find((s) => s.key === lead.serviceKey) ?? null;
  const ownerId = lead.status === "pending" ? lead.suggestedOwnerId : deal.ownerId ?? lead.suggestedOwnerId;
  const [u] = ownerId ? await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.id, ownerId)) : [];
  return {
    dealId: lead.dealId, status: lead.status, business: lead.business, serviceKey: lead.serviceKey, serviceName: svc ? serviceName(svc) : null,
    productKinds: lead.status === "pending" ? lead.productKinds : kindsOfDeal(deal.custom), notLeadReason: lead.notLeadReason, healthFlag: lead.healthFlag,
    confidence: lead.confidence, suggestedBy: lead.suggestedBy, owner: u ?? null, ownerReason: lead.status === "pending" ? lead.ownerReason : "", dealTitle: deal.title,
  };
}

/** Люди бизнеса для «Передать другому» / «Изменить»: сначала те, кто на смене, затем по числу открытых заявок. */
export async function peopleOf(business: Business, at: Date = new Date()): Promise<Person[]> {
  const U = schema.users;
  const users = (await db().select({ id: U.id, name: U.name, role: U.role, businesses: U.businesses }).from(U).where(eq(U.active, true)))
    .filter((u) => u.role !== "viewer" && (u.role === "owner" || u.businesses.includes(business)));
  if (!users.length) return [];
  const D = schema.deals;
  const open = await db().select({ ownerId: D.ownerId, n: sql<number>`count(*)::int` }).from(D)
    .where(and(eq(D.business, business), eq(D.status, "open"), inArray(D.ownerId, users.map((u) => u.id)))).groupBy(D.ownerId);
  const out: Person[] = [];
  for (const u of users) {
    const on = await isOnShift(u.id, at, business);
    out.push({ id: u.id, name: u.name || "—", onShift: on, shiftEnd: on ? await shiftEndsAt(u.id, at, business) : null, openDeals: open.find((r) => r.ownerId === u.id)?.n ?? 0 });
  }
  return out.sort((a, b) => Number(b.onShift) - Number(a.onShift) || a.openDeals - b.openDeals || a.name.localeCompare(b.name));
}
