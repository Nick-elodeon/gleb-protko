/**
 * Who sees what (D-46): the badge (none / ok / review / blocked) — every role with `health.badge.read` (admin, manager, owner),
 * never details; the answers «yes» — only `health.details.read` (owner, or a manager with the health flag) AND `requireStepUp()`.
 * Every read is an `audit_log` row (`read_c3`) written in the same transaction as the read. Server only (uses the session).
 */
import { eq } from "drizzle-orm";
import { schema } from "../db";
import type { Waiver, WaiverDecision, WaiverResult } from "../db/schema/consent";
import { decrypt, encrypt } from "../crypto";
import { HttpError, type Session } from "../auth";
import { can } from "../auth/can";
import { requireStepUp } from "../auth/totp";
import { mutate, withTx } from "../mutate";
import { currentKid, WaiverError } from "./service";
import { itemLabel } from "./waiver-text";

// ------------------------------------------------------------------ permissions

/** Badge: `health.badge.read` for Polar. */
export const canSeeBadge = (s: Session | null | undefined) => !!s && can(s, "health.badge.read", { business: "polar" });
/**
 * Details: `health.details.read`. The matrix wants a fresh step-up on the session object, which this app does not carry, so the
 * role part is asked with the step-up assumed and the real check is `requireStepUp()` in `readWaiverDetails`.
 */
export const canSeeDetails = (s: Session | null | undefined) => !!s && can({ ...s, stepUpUntil: Date.now() + 60_000 }, "health.details.read", { business: "polar" });

// ------------------------------------------------------------------ details (C3)

export type WaiverDetails = {
  id: string; version: string; signedAt: Date; result: WaiverResult; decision: WaiverDecision | null; reviewedAt: Date | null;
  items: { id: string; label: string }[]; note: string | null; reviewNote: string | null; purged: boolean;
};

function readEnc(w: Waiver, v: string | null): string | null {
  if (!v) return null;
  if (w.kid && w.kid !== currentKid()) throw new WaiverError("Ключ шифрования изменился: ответы анкеты нельзя прочитать.");
  return decrypt(v);
}

/**
 * Read the «yes» answers of a waiver. Needs `health.details.read` and a fresh step-up (`requireStepUp`; a no-op while 2FA is off).
 * The `read_c3` audit row is written in the same transaction, so a read without a log row cannot happen.
 */
export async function readWaiverDetails(session: Session, waiverId: string, opts: { code?: string | null } = {}): Promise<WaiverDetails> {
  if (!canSeeDetails(session)) throw new HttpError(403, "Ответы анкеты видит только владелец или сотрудник с правом «Здоровье».");
  await requireStepUp(session, { code: opts.code });
  return withTx(async (tx) => {
    const [w] = await tx.select().from(schema.waivers).where(eq(schema.waivers.id, waiverId));
    if (!w) throw new WaiverError("Анкета не найдена");
    const flagged = w.purgedAt ? null : readEnc(w, w.flaggedItems);
    const parsed = flagged ? (JSON.parse(flagged) as { items?: string[]; note?: string }) : {};
    const note = w.purgedAt ? null : readEnc(w, w.reviewNoteEnc);
    await mutate(tx, { entityType: "waiver", entityId: w.id, action: "read_c3", actor: { kind: "user", id: session.userId }, changes: { read: [null, "details"], contactId: [null, w.contactId] } });
    return {
      id: w.id, version: w.version, signedAt: w.signedAt, result: w.result, decision: w.decision, reviewedAt: w.reviewedAt, purged: !!w.purgedAt,
      items: (parsed.items ?? []).map((id) => ({ id, label: itemLabel(id) })), note: parsed.note ?? null, reviewNote: note,
    };
  });
}

/** The human decision for «нужно решить» / «нельзя». Same rights and step-up as reading the details. */
export async function decideWaiver(session: Session, waiverId: string, decision: WaiverDecision, note: string | null, opts: { code?: string | null } = {}): Promise<void> {
  if (!canSeeDetails(session)) throw new HttpError(403, "Решение о допуске принимает владелец или сотрудник с правом «Здоровье».");
  await requireStepUp(session, { code: opts.code });
  await withTx(async (tx) => {
    const [w] = await tx.select().from(schema.waivers).where(eq(schema.waivers.id, waiverId)).for("update");
    if (!w || w.purgedAt) throw new WaiverError("Анкета не найдена или уже удалена по сроку хранения");
    const text = (note ?? "").trim().slice(0, 500);
    await tx.update(schema.waivers).set({ decision, reviewedBy: session.userId, reviewedAt: new Date(), reviewNoteEnc: text ? encrypt(text) : null }).where(eq(schema.waivers.id, w.id));
    await mutate(tx, { entityType: "waiver", entityId: w.id, actor: { kind: "user", id: session.userId }, changes: { decision: [w.decision, decision] } });
    await tx.insert(schema.activities).values({ contactId: w.contactId, kind: "consent", text: decision === "allowed" ? "Допуск по анкете подтверждён" : "Допуск по анкете отклонён", business: "polar", actor: "staff" });
  });
}

