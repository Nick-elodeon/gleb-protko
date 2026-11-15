"use server";
/** Server actions of the «Согласия» block of the client card (4C). Staff-level: they change consent journal rows only. */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { userActor, withTx } from "@/lib/mutate";
import { CONSENT_PURPOSES, CONSENT_SOURCES } from "@/lib/db/schema/consent";
import { grantConsent, revokeConsent } from "./service";

export type ConsentActionResult = { ok: true } | { ok: false; error: string };

const Input = z.object({
  contactId: z.string().uuid(),
  purpose: z.enum(CONSENT_PURPOSES),
  status: z.enum(["granted", "withdrawn"]),
  source: z.enum(CONSENT_SOURCES).default("staff"),
  channel: z.string().trim().max(40).optional(),
  note: z.string().trim().max(300).optional(),
});

/** Manual mark (or withdrawal) with its source: «клиент согласился в WhatsApp», «сказал по телефону»… */
export async function setConsentAction(input: z.input<typeof Input>): Promise<ConsentActionResult> {
  try {
    const s = await requireSession("manager");
    if (!can(s, "entity.write", { type: "contact" })) return { ok: false, error: "Недостаточно прав для этого действия." };
    const i = Input.parse(input);
    const actor = userActor(s.userId);
    await withTx((tx) => (i.status === "granted" ? grantConsent : revokeConsent)(tx, i.contactId, {
      purpose: i.purpose, channel: i.channel || null, source: i.source, textVersion: "manual", evidence: i.note ? { note: i.note } : {}, actor,
    }));
    revalidatePath(`/crm/contacts/${i.contactId}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof z.ZodError ? "Проверьте данные формы." : e instanceof Error ? e.message : "Не удалось сохранить" };
  }
}
