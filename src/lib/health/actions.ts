"use server";
/**
 * Server actions of the «Здоровье» block (4C). Details and decisions need `health.details.read` + step-up; the link is available to
 * everyone who works with Polar bookings. Results never contain more than the caller may see.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { StepUpRequired } from "@/lib/auth/totp";
import { userActor, withTx } from "@/lib/mutate";
import { canSeeBadge, readWaiverDetails, decideWaiver, type WaiverDetails } from "./access";
import { issueWaiverLink } from "./service";

export type HealthActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; stepUp?: boolean };

function fail(e: unknown): { ok: false; error: string; stepUp?: boolean } {
  if (e instanceof StepUpRequired) return { ok: false, error: e.message, stepUp: true };
  const st = (e as { httpStatus?: number } | null)?.httpStatus;
  return { ok: false, error: e instanceof z.ZodError ? "Проверьте данные." : e instanceof Error && st && st < 500 ? e.message : "Не получилось. Попробуйте ещё раз." };
}

export type SerializedDetails = Omit<WaiverDetails, "signedAt" | "reviewedAt"> & { signedAt: string; reviewedAt: string | null };

export async function showWaiverAction(waiverId: string): Promise<HealthActionResult<{ details: SerializedDetails }>> {
  try {
    const s = await requireSession("manager");
    const d = await readWaiverDetails(s, z.string().uuid().parse(waiverId));
    return { ok: true, details: { ...d, signedAt: d.signedAt.toISOString(), reviewedAt: d.reviewedAt?.toISOString() ?? null } };
  } catch (e) { return fail(e); }
}

export async function decideWaiverAction(waiverId: string, decision: "allowed" | "denied", note: string): Promise<HealthActionResult> {
  try {
    const s = await requireSession("manager");
    await decideWaiver(s, z.string().uuid().parse(waiverId), z.enum(["allowed", "denied"]).parse(decision), note.slice(0, 500));
    revalidatePath("/crm/contacts/[id]", "page");
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** A fresh link for the guest (to hand over on the spot or to paste into a message). Returned once, never stored. */
export async function issueWaiverLinkAction(contactId: string, bookingId?: string | null): Promise<HealthActionResult<{ url: string; expiresAt: string | null }>> {
  try {
    const s = await requireSession("manager");
    if (!canSeeBadge(s)) return { ok: false, error: "Недостаточно прав для этого действия." };
    const id = z.string().uuid().parse(contactId);
    const link = await withTx((tx) => issueWaiverLink(tx, { contactId: id, bookingId: bookingId || null, actor: userActor(s.userId) }));
    return { ok: true, url: link.url, expiresAt: link.expiresAt?.toISOString() ?? null };
  } catch (e) { return fail(e); }
}
