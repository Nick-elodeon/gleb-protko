/**
 * «Пришёл» и красная анкета (D-46): если по анкете гостя допуска нет (бейдж «нельзя»), отметка визита не проходит молча.
 * Текст ошибки — без деталей здоровья (бейдж видят все, кто отмечает визиты; ответы — нет).
 * D-46: при `blocked` «Пришёл» требует решения владельца. Подтвердить в окне может только тот, кто вправе решать допуск
 * (`health.details.read` без учёта step-up: владелец или менеджер Polar с правом «Здоровье»); администратор и остальные
 * получают 403 и просят владельца решить в карточке клиента («Допущен» снимает блок). Решение пишется в аудит записи и в историю.
 */
import { schema } from "../db";
import { mutate, type Actor, type Tx } from "../mutate";
import { HttpError, type Session } from "../auth";
import { badgeOf } from "./service";
import { can } from "../auth/can";
import { desc, eq } from "drizzle-orm";
import { ymd } from "../time";

export const HEALTH_BLOCKED = "health_blocked";

export class HealthBlockError extends Error {
  httpStatus = 409;
  extra = { code: HEALTH_BLOCKED };
  constructor(message = BLOCK_TEXT) {
    super(message);
  }
}

export const BLOCK_TEXT = "По анкете гостя допуск не подтверждён (красный бейдж). Решение о допуске принимает владелец в карточке клиента. После решения «Допущен» отметьте «Пришёл» ещё раз.";

/** D-46: only who may decide the admission (owner, or a Polar manager with the health right) confirms in the dialog; logged. */
// Same role part as `canSeeDetails` (./access.ts, which needs next/headers): the step-up is asked there, not for the dialog.
export const canConfirmHealth = (s: Session): boolean => can({ ...s, stepUpUntil: Date.now() + 60_000 }, "health.details.read", { business: "polar" });

export type HealthOverride = { userId: string | null; name?: string };

/** `confirmHealth` from a request → the override, or a clear 403 for a role that may not confirm. */
export function healthOverrideOf(s: Session, confirm: boolean | undefined): HealthOverride | null {
  if (!confirm) return null;
  if (!canConfirmHealth(s)) throw new HttpError(403, "Допуск при красной анкете подтверждает владелец (или менеджер с правом «Здоровье») в карточке клиента.");
  return { userId: s.userId, name: s.name };
}

/** Throws `HealthBlockError` when the contact's current waiver says «нельзя» and nobody confirmed it. Call inside the transaction that marks the visit. */
export async function assertVisitAllowed(tx: Tx, p: { contactId: string | null; bookingId: string; visitAt: Date; actor?: Actor; override?: HealthOverride | null }): Promise<void> {
  if (!p.contactId) return;
  const W = schema.waivers;
  const [w] = await tx.select().from(W).where(eq(W.contactId, p.contactId)).orderBy(desc(W.signedAt)).limit(1);
  if (!w || w.purgedAt || w.validUntil < ymd(p.visitAt)) return;
  if (badgeOf(w) !== "blocked") return;
  if (!p.override) throw new HealthBlockError();
  await mutate(tx, {
    entityType: "booking", entityId: p.bookingId, actor: p.actor ?? { kind: "user", id: p.override.userId },
    changes: { healthOverride: [null, "confirmed"] },
  });
  await tx.insert(schema.activities).values({
    contactId: p.contactId, kind: "consent", business: "polar", ref: `booking:${p.bookingId}`, actor: p.override.name ?? "staff",
    text: "Визит отмечен при красной анкете: допуск подтверждён вручную",
  });
}
