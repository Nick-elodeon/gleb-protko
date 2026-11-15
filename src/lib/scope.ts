import { cookies } from "next/headers";
import type { Business } from "./db/schema";

export type Scope = "all" | Business;
export const SCOPE_COOKIE = "gp_scope";
export const SCOPES: Scope[] = ["all", "polar", "homestory"];

export const BIZ: Record<Business, { name: string; short: string; color: string; soft: string; rail: string; dot: string }> = {
  polar: { name: "Polar Recovery Club", short: "Polar", color: "#1E6FD9", soft: "bg-polar-soft text-polar", rail: "rail-polar", dot: "bg-polar" },
  homestory: { name: "HomeStory", short: "HomeStory", color: "#3D6B52", soft: "bg-home-soft text-home", rail: "rail-homestory", dot: "bg-home" },
};

/** The scope cookie limited to the businesses the user works in (D-43): a single-business user is always in it. */
export function clampScope(v: string | undefined, allowed: readonly Business[]): Scope {
  if (allowed.length === 1) return allowed[0];
  return (v === "polar" || v === "homestory") && allowed.includes(v) ? v : "all";
}

export async function getScope(): Promise<Scope> {
  const v = (await cookies()).get(SCOPE_COOKIE)?.value;
  const { getSession } = await import("./auth");
  const s = await getSession();
  return clampScope(v, s?.businesses ?? ["polar", "homestory"]);
}

/** Businesses visible in the current scope. */
export function scopeBiz(scope: Scope): Business[] {
  return scope === "all" ? ["polar", "homestory"] : [scope];
}
