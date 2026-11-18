/**
 * Approval policy (SPEC §10, `settings.approvals`): thresholds, expiry, delegate. Stored in the `settings` table under
 * the key `approvals`; the defaults live here (nothing is hard-coded in the places that ask).
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { isMarketingKind } from "@/lib/auth/danger";
import type { Approval } from "@/lib/db/schema";

export type Delegate = { user_id: string; until: string | null; max_cents: number | null; kinds: string[] };
export type ApprovalPolicy = {
  thresholds: {
    /** Quote total above this needs approval, cents. */
    quote_cents: number;
    /** Discount above this percent needs approval. */
    discount_pct: number;
    /** Expense above this needs approval, cents. */
    expense_cents: number;
    /** Refund above this needs approval, cents. 0 = every refund. */
    refund_cents: number;
  };
  default_expiry_days: number;
  /** Minimal age before an item can go into «Утвердить зелёные». */
  batch_min_age_min: number;
  /** «Отменить пакет» window and the delay of the batch execution. */
  batch_undo_min: number;
  delegate: Delegate | null;
};

export const APPROVAL_POLICY_DEFAULTS: ApprovalPolicy = {
  thresholds: { quote_cents: 150_000, discount_pct: 10, expense_cents: 10_000, refund_cents: 0 },
  default_expiry_days: 7,
  batch_min_age_min: 10,
  batch_undo_min: 10,
  delegate: null,
};

export const POLICY_KEY = "approvals";

function merge(stored: unknown): ApprovalPolicy {
  const s = (stored && typeof stored === "object" ? stored : {}) as Partial<ApprovalPolicy>;
  const d = APPROVAL_POLICY_DEFAULTS;
  const num = (v: unknown, def: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : def);
  const dl = s.delegate && typeof s.delegate === "object" && (s.delegate as Delegate).user_id ? (s.delegate as Delegate) : null;
  return {
    thresholds: {
      quote_cents: num(s.thresholds?.quote_cents, d.thresholds.quote_cents),
      discount_pct: num(s.thresholds?.discount_pct, d.thresholds.discount_pct),
      expense_cents: num(s.thresholds?.expense_cents, d.thresholds.expense_cents),
      refund_cents: num(s.thresholds?.refund_cents, d.thresholds.refund_cents),
    },
    default_expiry_days: Math.max(1, num(s.default_expiry_days, d.default_expiry_days)),
    batch_min_age_min: num(s.batch_min_age_min, d.batch_min_age_min),
    batch_undo_min: Math.max(1, num(s.batch_undo_min, d.batch_undo_min)),
    delegate: dl ? { user_id: dl.user_id, until: dl.until ?? null, max_cents: dl.max_cents ?? null, kinds: Array.isArray(dl.kinds) ? dl.kinds : [] } : null,
  };
}

/** Read the policy (no cache: one indexed row; changes apply at once). */
export async function getApprovalPolicy(): Promise<ApprovalPolicy> {
  const rows = (await db().execute(sql`select value from settings where key = ${POLICY_KEY} and business is null limit 1`)) as unknown as { value: unknown }[];
  return merge(rows[0]?.value);
}

export async function setApprovalPolicy(patch: { thresholds?: Partial<ApprovalPolicy["thresholds"]>; default_expiry_days?: number; delegate?: Delegate | null }): Promise<ApprovalPolicy> {
  const cur = await getApprovalPolicy();
  const next = merge({
    ...cur, ...patch,
    thresholds: { ...cur.thresholds, ...(patch.thresholds ?? {}) },
    delegate: patch.delegate === undefined ? cur.delegate : patch.delegate,
  });
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${POLICY_KEY}, null, ${JSON.stringify(next)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  return next;
}

/** Does `s` act as the delegate of the approvals owner right now (vacation mode, D-55)? */
export function delegateAllows(policy: ApprovalPolicy, s: Pick<Session, "userId" | "businesses">, a: Pick<Approval, "kind" | "amountCents" | "business" | "requestedBy">, now = new Date()): boolean {
  const d = policy.delegate;
  if (!d || d.user_id !== s.userId) return false;
  if (a.requestedBy && a.requestedBy === s.userId) return false;
  if (d.until && new Date(d.until).getTime() <= now.getTime()) return false;
  if (d.kinds.length && !d.kinds.includes(a.kind)) return false;
  if (d.max_cents != null && a.amountCents != null && a.amountCents > d.max_cents) return false;
  if (a.business && !s.businesses.includes(a.business)) return false;
  // Critic P0-2: an unassigned marketing approval (shared budget, account level) is the owner's, even on vacation.
  if (a.business == null && isMarketingKind(a.kind)) return false;
  return true;
}

/** The one place that answers «may this person decide this approval». Author never decides their own. */
export function canDecide(policy: ApprovalPolicy, s: Session, a: Pick<Approval, "kind" | "amountCents" | "business" | "requestedBy" | "entityType"> & { risk?: Approval["risk"] | null }, now = new Date()): boolean {
  // Wave 5 (5E): erasure and retention are decided by the owner only (`data.manage`): no manager limit, no delegate.
  if (a.kind === "data.delete" || a.kind === "data.retention") return can(s, "data.manage") && (!a.requestedBy || a.requestedBy !== s.userId);
  // Wave 6B: closing a month is decided by the owner only (`finance.close`); the request is made by the owner too, so there is no author rule here.
  if (a.kind === "month.close") return can(s, "finance.close");
  // M4-8 (D-55): releasing the emergency stop is the owner's (2FA on the site) or the delegate's — never a manager's approve limit.
  if (a.kind === "ads.emergency_stop") return (s.role === "owner" && (!a.requestedBy || a.requestedBy !== s.userId)) || delegateAllows(policy, s, a, now);
  // Critic P0-2: a marketing approval without a business (shared budget / shared set / account level) — owner only.
  if (a.business == null && isMarketingKind(a.kind) && s.role !== "owner") return false;
  // Critic P1-3 / M3 review: a marketing change whose money is unknown (amount null, risk high: resume of an object with no known budget)
  // is the owner's — `approval.decide` lets a manager through on a null amount.
  if (isMarketingKind(a.kind) && a.risk === "high" && s.role !== "owner") return false;
  if (can(s, "approval.decide", { type: a.entityType ?? undefined, business: a.business, authorId: a.requestedBy, amountCents: a.amountCents })) return true;
  return delegateAllows(policy, s, a, now);
}

/**
 * Does `s` hold the authority themselves (owner, or an approver within the limit)? Then their own «Send» does not need a
 * second person: the gate lets them through. The author rule applies to requests that exist, not to those never made.
 */
export function holdsAuthority(s: Session, r: { amountCents?: number | null; business?: Approval["business"] }): boolean {
  return can(s, "approval.decide", { business: r.business ?? undefined, authorId: null, amountCents: r.amountCents ?? null });
}
