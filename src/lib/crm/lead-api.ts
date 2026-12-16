/** Общая часть маршрутов «Принять / Изменить / Не заявка» (по диалогу и по сделке). */
import { z } from "zod";
import type { Session } from "@/lib/auth";
import { HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { decideLead, type LeadDecision } from "./leads";
import { PRODUCT_KINDS } from "./services";

export const LeadBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept") }),
  z.object({
    action: z.literal("change"), serviceKey: z.string().min(1).max(40).optional(), productKinds: z.array(z.enum(PRODUCT_KINDS)).max(5).optional(),
    ownerId: z.string().uuid().nullable().optional(),
  }),
  z.object({ action: z.literal("not_lead"), reason: z.string().trim().max(200).optional() }),
]);

export async function runLeadDecision(s: Session, dealId: string, b: z.infer<typeof LeadBody>) {
  if (!can(s, "nav.inbox")) throw new HttpError(403, "Входящие вам недоступны.");
  return decideLead(dealId, b as LeadDecision, { userId: s.userId, name: s.name });
}
