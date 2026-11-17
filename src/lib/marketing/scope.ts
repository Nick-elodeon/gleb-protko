/**
 * Business scope of «Маркетинг» (MARKETING-PLAN §1.1, §2.3; 12-ux-screens §1.2). Server side: the URL decides, then the cookie
 * `gp_scope`, then a default. The cookie and `?biz=` are only a choice of view, never a right:
 *   - a business that is not in `session.businesses` is never returned (parameter or cookie);
 *   - «Оба» (`all`) only for `marketing.view_all` (the owner); for anybody else `all` is silently replaced by their own business;
 *   - a user of one business always gets that business.
 * The resolver is pure (`resolveMarketingScope`); `marketingScope()` reads the cookie and the session.
 */
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { can } from "../auth/can";
import { SCOPE_COOKIE } from "../scope";

export type MarketingScopeValue = "all" | Business;
export type MarketingScope = {
  /** What the switch shows as selected. */
  scope: MarketingScopeValue;
  /** Businesses whose data the page may read (one, or both for the owner in «Оба»). */
  biz: Business[];
  /** Segments of the switch for this user (`[]` or one item: no switch, a static chip). */
  options: MarketingScopeValue[];
  /** The URL asked for a view this user may not have (shown as a replaced value, not an error). */
  replaced: boolean;
  /** The owner sees the sum and the «Не распределено» line. */
  isAll: boolean;
};

const BIZ_ORDER: Business[] = ["polar", "homestory"];
const isBiz = (v: unknown): v is Business => v === "polar" || v === "homestory";
const isScope = (v: unknown): v is MarketingScopeValue => v === "all" || isBiz(v);

export function marketingOptions(s: Pick<Session, "role" | "businesses" | "flags" | "features" | "job" | "userId" | "approveLimitCents">): MarketingScopeValue[] {
  const mine = BIZ_ORDER.filter((b) => s.businesses.includes(b));
  if (mine.length <= 1) return mine;
  return can(s as Session, "marketing.view_all") ? ["polar", "homestory", "all"] : mine;
}

/** Pure: `param` is `?biz=`, `cookie` is `gp_scope`. */
export function resolveMarketingScope(session: Session, param?: string | null, cookie?: string | null): MarketingScope {
  const options = marketingOptions(session);
  const mine = options.filter(isBiz);
  const allowed = (v: unknown): v is MarketingScopeValue => isScope(v) && options.includes(v);
  const switchable = options.length > 1;
  // «all» asked by someone who may not: replaced by a business (their own / the first one they have)
  const replaced = !!param && isScope(param) && !allowed(param) || (!!param && !isScope(param));
  const def: MarketingScopeValue = options.includes("all") ? "all" : (mine[0] ?? "polar");
  const scope: MarketingScopeValue = !switchable ? (mine[0] ?? def) : allowed(param) ? param : allowed(cookie) ? cookie : def;
  return { scope, biz: scope === "all" ? [...mine] : mine.includes(scope as Business) ? [scope as Business] : [], options: switchable ? options : [], replaced, isAll: scope === "all" };
}

/** Server entry: `marketingScope(session, searchParams.biz)`. */
export async function marketingScope(session: Session, param?: string | string[] | null): Promise<MarketingScope> {
  const { cookies } = await import("next/headers");
  const cookie = (await cookies()).get(SCOPE_COOKIE)?.value;
  const p = Array.isArray(param) ? param[0] : param;
  return resolveMarketingScope(session, p, cookie);
}
