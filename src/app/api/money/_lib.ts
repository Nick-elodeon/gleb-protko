import { assertCan, type Resource } from "@/lib/auth/can";
import { requireSession, type Session } from "@/lib/auth";
import type { Business } from "@/lib/db/schema";
import { userActor } from "@/lib/mutate";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { HttpError } from "@/lib/auth";

/** Money routes: a session plus `finance.read` / `finance.write` for the object's business (owner; a manager or viewer with the finance flag). */
export type MoneyFeature = "money.invoices" | "money.expenses" | "money.paylink" | "money.bank" | "money.reports" | "money.close";
export async function financeSession(write: boolean, business?: Business | null, feature: MoneyFeature = "money.invoices"): Promise<Session> {
  const s = await requireSession("viewer");
  if (!(await loadFeatureFlags())[feature]) throw new HttpError(404, "Эта функция выключена владельцем.");
  const res: Resource = { business: business ?? undefined, type: "invoice" };
  assertCan(s, write ? "finance.write" : "finance.read", res, "Деньги доступны владельцу и тем, кому открыты финансы.");
  return s;
}
export const actorOf = (s: Session) => userActor(s.userId);
export const nameOf = (s: Session) => ({ id: s.userId, name: s.name });
