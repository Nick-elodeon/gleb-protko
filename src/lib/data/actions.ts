"use server";
/** Server actions of the «Данные клиента» screens (5E). Owner (`data.manage`) only; results carry only what the owner may see. */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { StepUpRequired } from "@/lib/auth/totp";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { setSetting } from "@/lib/settings";
import { DATA_REQUEST_CHANNELS, DATA_REQUEST_KINDS, DATA_REQUEST_STATUSES } from "@/lib/db/schema/data";
import { createDataRequest, updateDataRequest } from "./requests";
import { buildRetentionReport } from "./retention";
import { normalizeRetention } from "./retention-config";
import { assertDataManager, requestErasure, setNoAi, withdrawAllConsents } from "./wizard";

export type DataActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; code?: string; stepUp?: boolean };

function fail(e: unknown): { ok: false; error: string; code?: string; stepUp?: boolean } {
  if (e instanceof StepUpRequired) return { ok: false, error: e.message, stepUp: true };
  const x = e as { httpStatus?: number; status?: number; code?: string } | null;
  const st = x?.httpStatus ?? x?.status;
  return { ok: false, code: x?.code, error: e instanceof z.ZodError ? "Проверьте данные формы." : e instanceof Error && st && st < 500 ? e.message : "Не получилось. Попробуйте ещё раз." };
}
const Uuid = z.string().uuid();

export async function requestErasureAction(input: { contactId: string; force?: boolean; requestId?: string | null }): Promise<DataActionResult<{ approvalId: string }>> {
  try {
    const s = await requireSession("owner");
    const i = z.object({ contactId: Uuid, force: z.boolean().optional(), requestId: Uuid.nullish() }).parse(input);
    const r = await requestErasure(s, i);
    revalidatePath(`/crm/contacts/${i.contactId}/data`);
    return { ok: true, approvalId: r.approvalId };
  } catch (e) { return fail(e); }
}

export async function withdrawConsentsAction(contactId: string): Promise<DataActionResult<{ count: number }>> {
  try {
    const s = await requireSession("owner");
    const id = Uuid.parse(contactId);
    const count = await withdrawAllConsents(s, id, "Отзыв из мастера «Данные клиента»");
    revalidatePath(`/crm/contacts/${id}/data`);
    return { ok: true, count };
  } catch (e) { return fail(e); }
}

export async function setNoAiAction(contactId: string, on: boolean): Promise<DataActionResult> {
  try {
    const s = await requireSession("owner");
    const id = Uuid.parse(contactId);
    await setNoAi(s, id, !!on);
    revalidatePath(`/crm/contacts/${id}/data`);
    return { ok: true };
  } catch (e) { return fail(e); }
}

const NewReq = z.object({
  kind: z.enum(DATA_REQUEST_KINDS), contactId: Uuid.nullish(), channel: z.enum(DATA_REQUEST_CHANNELS).default("email"),
  receivedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().trim().max(500).optional(), identityChecked: z.boolean().optional(),
});
export async function logRequestAction(input: z.input<typeof NewReq>): Promise<DataActionResult<{ id: string }>> {
  try {
    const s = await requireSession("owner");
    assertDataManager(s);
    const i = NewReq.parse(input);
    const row = await withTx((tx) => createDataRequest(tx, {
      kind: i.kind, contactId: i.contactId ?? null, channel: i.channel, note: i.note, identityChecked: i.identityChecked,
      receivedAt: i.receivedAt ? new Date(`${i.receivedAt}T09:00:00`) : undefined, actor: userActor(s.userId),
    }));
    revalidatePath("/settings/data/privacy");
    return { ok: true, id: row.id };
  } catch (e) { return fail(e); }
}

export async function updateRequestAction(id: string, patch: { status?: (typeof DATA_REQUEST_STATUSES)[number]; identityChecked?: boolean; note?: string }): Promise<DataActionResult> {
  try {
    const s = await requireSession("owner");
    assertDataManager(s);
    const p = z.object({ status: z.enum(DATA_REQUEST_STATUSES).optional(), identityChecked: z.boolean().optional(), note: z.string().max(500).optional() }).parse(patch);
    await withTx((tx) => updateDataRequest(tx, Uuid.parse(id), p, userActor(s.userId)));
    revalidatePath("/settings/data/privacy");
    return { ok: true };
  } catch (e) { return fail(e); }
}

export async function saveRetentionSettingsAction(input: Record<string, unknown>): Promise<DataActionResult> {
  try {
    const s = await requireSession("owner");
    assertDataManager(s);
    const next = normalizeRetention(input as never);
    await setSetting("data.retention", next);
    await withTx((tx) => mutate(tx, { entityType: "settings", entityId: "data.retention", actor: userActor(s.userId), changes: Object.fromEntries(Object.entries(next).map(([k, v]) => [k, [null, v]])) }));
    revalidatePath("/settings/data/privacy");
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** «Проверить сейчас»: the same dry run the worker does every night. Creates a report and an approval; deletes nothing. */
export async function runRetentionDryRunAction(): Promise<DataActionResult<{ status: string; items: number }>> {
  try {
    const s = await requireSession("owner");
    assertDataManager(s);
    const r = await buildRetentionReport(new Date(), { actor: userActor(s.userId) });
    revalidatePath("/settings/data/privacy");
    return { ok: true, status: r.status, items: r.report?.items.length ?? 0 };
  } catch (e) { return fail(e); }
}
