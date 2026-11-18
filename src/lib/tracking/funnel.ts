/**
 * «Сквозная воронка» `/ads/funnel` (M6, MARKETING-PLAN G.6): leads (`lead_attribution`, spam excluded, one person = one lead per 30 days)
 * → Polar: запись → визит → оплата; HomeStory: замер → заказ → оплата. Every step has three numbers and a price:
 *   price of a step = paid spend of the period (Meta + Google, `ads/repo`) / the leads ATTRIBUTED to a paid platform that reached the step;
 *   «Без привязки» = leads with no source at all (`method = unknown`), listed for the «Разметить» queue;
 *   «по ответу клиента» = self-reported (not a campaign, shown apart).
 * Stages inherit the lead by contact: a booking / order / payment of the contact after `lead_at` within the window. Revenue only from
 * `payments` (no `bookings.amount` added: no double count). No session here: the caller checks `ads.read` and the business scope.
 */
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { LeadAttribution } from "../db/schema/tracking";
import { adsTotals } from "../ads/repo";
import { toCents } from "../money";
import { TZ } from "../time";
import { dayShift } from "../marketing/period";
import { isPaid } from "./capture";
import { isAttributed } from "./resolve";
import { threeNumbers, type ThreeNumbers } from "./three-numbers";

export const STAGE_DAYS = 120;
const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);

export const STEP_LABELS: Record<Business, [string, string, string, string]> = {
  polar: ["Заявки", "Записи", "Визиты", "Оплаты"],
  homestory: ["Заявки", "Замеры", "Заказы", "Оплаты"],
};

export type FunnelStep = { key: "lead" | "step2" | "step3" | "paid"; label: string; count: number; attributed: number; unattributed: number; priceCents: number | null };
export type PlatformRow = { platform: "meta" | "google" | "organic" | "self" | "unknown"; label: string; leads: number; step2: number; step3: number; paid: number; revenueCents: number; spendCents: number | null; cplCents: number | null; costPerPaidCents: number | null };
export type UnattributedLead = { id: string; contactId: string; contactName: string; leadKind: string; leadAt: string; reason: string | null };
export type Funnel = {
  business: Business; from: string; to: string;
  spend: { meta: number; google: number; total: number };
  steps: FunnelStep[]; byPlatform: PlatformRow[];
  three: { meta: ThreeNumbers; google: ThreeNumbers; all: ThreeNumbers };
  unattributed: UnattributedLead[]; selfReported: number; spam: number;
  consent: { deliveries: number; skipped: number; share: number | null };
};

const PLATFORM_LABEL: Record<PlatformRow["platform"], string> = { meta: "Реклама Meta", google: "Реклама Google", organic: "Без рекламы (соцсети, поиск, сайт)", self: "По ответу клиента", unknown: "Без привязки" };
const ORDER_DONE = ["prepaid", "pickup", "in_work", "ready", "delivery", "done"];

type LeadReach = { lead: LeadAttribution; step2: boolean; step3: boolean; paid: boolean; revenueCents: number };

async function reach(business: Business, leads: LeadAttribution[]): Promise<LeadReach[]> {
  const contacts = [...new Set(leads.map((l) => l.contactId))];
  if (!contacts.length) return [];
  const pays = await db().select({ contactId: schema.payments.contactId, amount: schema.payments.amount, paidAt: schema.payments.paidAt }).from(schema.payments)
    .where(and(eq(schema.payments.business, business), inArray(schema.payments.contactId, contacts), sql`${schema.payments.voidedAt} is null`));
  const bookings = business === "polar"
    ? await db().select({ contactId: schema.bookings.contactId, status: schema.bookings.status, at: sql<Date>`coalesce(${schema.bookings.createdAtSource}, ${schema.bookings.startsAt})` }).from(schema.bookings).where(inArray(schema.bookings.contactId, contacts))
    : [];
  const orders = business === "homestory"
    ? await db().select({ contactId: schema.orders.contactId, stage: schema.orders.stage, measureAt: schema.orders.measureAt, createdAt: schema.orders.createdAt }).from(schema.orders).where(inArray(schema.orders.contactId, contacts))
    : [];
  // M6 review: one booking / order / payment belongs to ONE lead — the latest lead of the contact whose window holds it — so two leads of
  // the same person (more than 30 days apart) never count the same payment twice (revenue, «Оплаты» and the price of a step).
  const byContact = new Map<string, LeadAttribution[]>();
  for (const l of leads) byContact.set(l.contactId, [...(byContact.get(l.contactId) ?? []), l]);
  const winOf = (l: LeadAttribution, d: Date | null | undefined) => !!d && new Date(d).getTime() >= l.leadAt.getTime() - 86_400_000 && new Date(d).getTime() <= l.leadAt.getTime() + STAGE_DAYS * 86_400_000;
  const ownerOf = (contactId: string | null, d: Date | null | undefined): string | null => {
    let best: LeadAttribution | null = null;
    for (const l of (contactId ? byContact.get(contactId) : undefined) ?? []) if (winOf(l, d) && (!best || l.leadAt.getTime() > best.leadAt.getTime())) best = l;
    return best?.id ?? null;
  };
  return leads.map((l) => {
    const inWin = (d: Date | null | undefined) => ownerOf(l.contactId, d) === l.id;
    let step2 = false, step3 = false;
    if (business === "polar") {
      const bs = bookings.filter((b) => b.contactId === l.contactId && inWin(b.at) && (b.status === "booked" || b.status === "attended"));
      step2 = bs.length > 0 || !!l.bookingId; step3 = bs.some((b) => b.status === "attended");
    } else {
      const os = orders.filter((o) => o.contactId === l.contactId && inWin(o.createdAt) && o.stage !== "cancelled");
      step2 = os.some((o) => o.measureAt || o.stage !== "new"); step3 = os.some((o) => ORDER_DONE.includes(o.stage));
    }
    const ps = pays.filter((p) => p.contactId === l.contactId && inWin(p.paidAt));
    const revenueCents = ps.reduce((s, p) => s + toCents(p.amount), 0);
    return { lead: l, step2, step3, paid: revenueCents > 0, revenueCents };
  });
}

const rowKey = (l: LeadAttribution): PlatformRow["platform"] =>
  isAttributed(l) ? (l.platform as "meta" | "google") : l.method === "self_reported" ? "self" : l.method === "unknown" ? "unknown" : "organic";

export async function loadFunnel(business: Business, from: string, to: string): Promise<Funnel> {
  const LA = schema.leadAttribution;
  const all = await db().select().from(LA).where(and(eq(LA.business, business), gte(LA.leadAt, dayStart(from)), lt(LA.leadAt, dayStart(dayShift(to, 1)))));
  const leads = all.filter((l) => !l.spam);
  const scope = { biz: [business], unassigned: false };
  const [meta, google] = await Promise.all([adsTotals(scope, from, to, "meta"), adsTotals(scope, from, to, "google")]);
  const spend = { meta: meta.spendCents, google: google.spendCents, total: meta.spendCents + google.spendCents };
  const r = await reach(business, leads);
  const labels = STEP_LABELS[business];
  const stepOf = (k: FunnelStep["key"], x: LeadReach) => (k === "lead" ? true : k === "step2" ? x.step2 : k === "step3" ? x.step3 : x.paid);
  const steps: FunnelStep[] = (["lead", "step2", "step3", "paid"] as const).map((k, i) => {
    const reached = r.filter((x) => stepOf(k, x));
    const attributed = reached.filter((x) => isAttributed(x.lead)).length;
    const paidAttributed = reached.filter((x) => isAttributed(x.lead) && isPaid(x.lead.platform)).length;
    return { key: k, label: labels[i], count: reached.length, attributed, unattributed: reached.filter((x) => x.lead.method === "unknown").length, priceCents: paidAttributed && spend.total ? Math.round(spend.total / paidAttributed) : null };
  });
  const rows = new Map<PlatformRow["platform"], PlatformRow>();
  for (const x of r) {
    const k = rowKey(x.lead);
    const row = rows.get(k) ?? { platform: k, label: PLATFORM_LABEL[k], leads: 0, step2: 0, step3: 0, paid: 0, revenueCents: 0, spendCents: k === "meta" ? spend.meta : k === "google" ? spend.google : null, cplCents: null, costPerPaidCents: null };
    row.leads++; if (x.step2) row.step2++; if (x.step3) row.step3++; if (x.paid) row.paid++; row.revenueCents += x.revenueCents;
    rows.set(k, row);
  }
  for (const k of ["meta", "google"] as const) if (!rows.has(k) && spend[k] > 0) rows.set(k, { platform: k, label: PLATFORM_LABEL[k], leads: 0, step2: 0, step3: 0, paid: 0, revenueCents: 0, spendCents: spend[k], cplCents: null, costPerPaidCents: null });
  for (const row of rows.values()) {
    if (row.spendCents != null) { row.cplCents = row.leads ? Math.round(row.spendCents / row.leads) : null; row.costPerPaidCents = row.paid ? Math.round(row.spendCents / row.paid) : null; }
  }
  const order: PlatformRow["platform"][] = ["meta", "google", "organic", "self", "unknown"];
  const unknown = leads.filter((l) => l.method === "unknown");
  const names = unknown.length ? await db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).where(inArray(schema.contacts.id, unknown.map((l) => l.contactId))) : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const total = leads.length, unattr = unknown.length;
  const consent = await consentShare(business, from, to);
  return {
    business, from, to, spend, steps, byPlatform: order.filter((k) => rows.has(k)).map((k) => rows.get(k)!),
    three: {
      meta: threeNumbers(meta.leads, leads.filter((l) => isAttributed(l) && l.platform === "meta").length, unattr, total),
      google: threeNumbers(google.leads, leads.filter((l) => isAttributed(l) && l.platform === "google").length, unattr, total),
      all: threeNumbers(meta.leads + google.leads, leads.filter((l) => isAttributed(l)).length, unattr, total),
    },
    unattributed: unknown.sort((a, b) => b.leadAt.getTime() - a.leadAt.getTime()).slice(0, 50).map((l) => ({ id: l.id, contactId: l.contactId, contactName: nameOf.get(l.contactId) ?? "Клиент", leadKind: l.leadKind, leadAt: l.leadAt.toISOString(), reason: l.unattributedReason })),
    selfReported: leads.filter((l) => l.method === "self_reported").length, spam: all.length - leads.length, consent,
  };
}

/** Share of `skipped_consent` among the deliveries of the period (shown apart, not a failure: `13` P2-18). */
export async function consentShare(business: Business, from: string, to: string): Promise<Funnel["consent"]> {
  const E = schema.conversionEvents, D = schema.conversionDeliveries;
  const [r] = await db().select({ n: sql<number>`count(*)::int`, skipped: sql<number>`count(*) filter (where ${D.status} = 'skipped_consent')::int` })
    .from(D).innerJoin(E, eq(E.id, D.conversionEventId))
    .where(and(eq(E.business, business), gte(E.occurredAt, dayStart(from)), lt(E.occurredAt, dayStart(dayShift(to, 1)))));
  const n = r?.n ?? 0;
  return { deliveries: n, skipped: r?.skipped ?? 0, share: n ? (r?.skipped ?? 0) / n : null };
}
