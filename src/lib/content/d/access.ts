/** Permissions and business scope of package D (SOCIAL-ASSIST-PORT §4.7): `content.write` for changes, business scope of the person. */
import { can, type Action } from "@/lib/auth/can";
import type { Session } from "@/lib/auth";
import type { Business } from "@/lib/db/schema";
import { UserError } from "@/lib/crm/errors";

export function assertContent(s: Session, action: Action, business?: Business | null, what = "Недостаточно прав для этого действия."): void {
  if (!can(s, action, { business: business ?? null })) throw new UserError(what, 403);
}

/** May the person see/change a row of this business? `null` (ideas created before wave 5, not assigned to a business) is seen only by a person who works with both businesses. */
export const inScope = (s: Session, business: Business | null) => (business === null ? s.businesses.length > 1 : s.businesses.includes(business));

export function assertScope(s: Session, business: Business | null): void {
  if (!inScope(s, business)) throw new UserError("Это относится к другому бизнесу: нет доступа.", 403);
}

/** Businesses the person works with (for filters); a single value narrows by the header scope. */
export const scopeList = (s: Session, only?: Business | "all" | null): Business[] =>
  only && only !== "all" ? (s.businesses.includes(only) ? [only] : []) : s.businesses;
