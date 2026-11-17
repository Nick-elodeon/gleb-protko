/** Builders: ask for an approval about a known object, with server-built texts and checks. */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { withTx, userActor } from "@/lib/mutate";
import { deliverMany } from "@/lib/notify";
import { describeCampaign, describePost, describeQuote, type Described } from "./describe";
import { getApprovalPolicy, holdsAuthority, type ApprovalPolicy } from "./policy";
import { requestApproval } from "./service";
import type { ApprovalKind, ApprovalResult } from "./types";

export async function describeFor(kind: string, entityId: string): Promise<Described | null> {
  const policy = await getApprovalPolicy();
  if (kind === "post.publish") return describePost(entityId);
  if (kind === "quote.send" || kind === "discount") return describeQuote(entityId, policy);
  if (kind === "campaign.send") return describeCampaign(entityId);
  if (kind === "month.close") return (await import("@/lib/reports/close")).describeMonthClose(entityId);
  return null;
}

/** Pure: does this action cross a threshold of the policy? */
export function requiresApproval(policy: ApprovalPolicy, kind: "quote.send" | "discount" | "expense" | "refund" | "campaign.send", v: { amountCents?: number | null; discountPct?: number | null }): boolean {
  const t = policy.thresholds;
  switch (kind) {
    case "quote.send": return (v.amountCents ?? 0) > t.quote_cents;
    case "discount": return (v.discountPct ?? 0) > t.discount_pct;
    case "expense": return (v.amountCents ?? 0) > t.expense_cents;
    case "refund": return (v.amountCents ?? 0) > t.refund_cents;
    case "campaign.send": return true;
  }
}

async function ask(session: Session, kind: ApprovalKind, entity: { type: string; id: string }, d: Described, extra: { why?: string } = {}): Promise<ApprovalResult> {
  const r = await withTx((tx) => requestApproval(tx, {
    kind, entity, title: d.title, summary: d.summary, payload: {}, preview: d.preview, checks: d.checks, risk: d.risk, amountCents: d.amountCents,
    requestedBy: session.userId, business: d.business, reversible: d.reversible, entityVersion: d.entityVersion, why: extra.why,
  }));
  await deliverMany(r.notificationIds);
  return r;
}

/**
 * Gate of «Отправить КП». Returns the approval when the quote has to go through one (amount over the threshold, or a
 * discount over it) and the sender cannot decide it themselves; null — send now.
 */
export async function gateQuoteSend(session: Session, quoteId: string): Promise<ApprovalResult | null> {
  const policy = await getApprovalPolicy();
  const [q] = await db().select({ status: schema.quotes.status }).from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q || q.status !== "draft") return null; // already sent: nothing to ask
  const d = await describeQuote(quoteId, policy);
  if (!d) return null;
  const pct = Number((d.preview.rows as [string, string][]).find((r) => r[0] === "Скидка")?.[1].split(" ")[0] ?? 0);
  const overTotal = requiresApproval(policy, "quote.send", { amountCents: d.amountCents });
  const overDisc = requiresApproval(policy, "discount", { discountPct: pct });
  if (!overTotal && !overDisc) return null;
  if (holdsAuthority(session, { amountCents: d.amountCents, business: "homestory" })) return null;
  const why = [overTotal ? `сумма выше порога ${policy.thresholds.quote_cents / 100} €` : "", overDisc ? `скидка выше порога ${policy.thresholds.discount_pct} %` : ""].filter(Boolean).join(", ");
  return ask(session, overTotal ? "quote.send" : "discount", { type: "quote", id: quoteId }, d, { why: `Нужно второе мнение: ${why}.` });
}

/** Gate of «Отправить рассылку»: everyone who cannot approve asks; an approver sends directly. */
export async function gateCampaignSend(session: Session, campaignId: string): Promise<ApprovalResult | null> {
  const d = await describeCampaign(campaignId);
  if (!d) return null;
  if (holdsAuthority(session, { business: d.business })) return null;
  return ask(session, "campaign.send", { type: "campaign", id: campaignId }, d, { why: "Рассылка уходит многим клиентам сразу и не отзывается." });
}

/** Expense / refund above the threshold. Returns the approval, or null when the amount is within the threshold or the user may approve it. */
export async function gateAmount(session: Session, kind: "expense" | "refund", input: { entity?: { type: string; id: string } | null; title: string; amountCents: number; business?: "polar" | "homestory" | null; payload?: Record<string, unknown> }): Promise<ApprovalResult | null> {
  const policy = await getApprovalPolicy();
  if (!requiresApproval(policy, kind, { amountCents: input.amountCents })) return null;
  if (holdsAuthority(session, { amountCents: input.amountCents, business: input.business })) return null;
  const r = await withTx((tx) => requestApproval(tx, {
    kind, entity: input.entity ?? null, title: input.title, payload: input.payload ?? {}, risk: "high", amountCents: input.amountCents, requestedBy: session.userId,
    business: input.business ?? null, summary: kind === "refund" ? "Возврат денег клиенту." : "Расход выше порога.", reversible: false,
  }));
  await deliverMany(r.notificationIds);
  return r;
}

export { userActor };
