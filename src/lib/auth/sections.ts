/**
 * Section toggles of a person (0058). Data: `users.sections = { allow, grant? }` (null = no narrowing).
 *
 *   allow — the menu sections the person may see at most. It can only NARROW what the role matrix gives (`can()` still asks the role first).
 *   grant — sections the preset gives explicitly even when the role says no. Only the sections in GRANTABLE are honoured,
 *           and a section tied to a business (bookings → Polar, orders → HomeStory) still needs that business.
 *           Money, settings, marketing, content and ads can never be granted this way: they stay with the role and its flags.
 *   The owner always sees everything; `today` and `decisions` (own approvals) are always on.
 */
import type { Business } from "../db/schema";

export type UserSections = { allow: string[]; grant?: string[] };

/** Sections the owner can switch per person (the keys of `nav.*`). */
export const SECTION_KEYS = ["inbox", "clients", "bookings", "tasks", "orders", "money", "marketing", "content", "ads", "settings"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

/** A toggle may give these beyond the role (read-only work screens, no money, no settings). */
export const GRANTABLE = new Set<string>(["inbox", "tasks", "bookings", "orders"]);
const NEEDS_BIZ: Record<string, Business> = { bookings: "polar", orders: "homestory" };
const ALWAYS_ON = new Set(["today", "decisions"]);

export function cleanSections(v: unknown): UserSections | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { allow?: unknown; grant?: unknown };
  if (!Array.isArray(o.allow)) return null;
  const keys = new Set<string>(SECTION_KEYS);
  const allow = [...new Set(o.allow.filter((x): x is string => typeof x === "string" && keys.has(x)))];
  const grant = Array.isArray(o.grant) ? [...new Set(o.grant.filter((x): x is string => typeof x === "string" && GRANTABLE.has(x)))] : [];
  return grant.length ? { allow, grant } : { allow };
}

/**
 * The verdict of the toggles for `nav.<id>` given what the role matrix said (`base`). `id` is the part after `nav.`.
 * No sections or an owner: the matrix decides alone.
 */
export function sectionsVerdict(s: { role: string; businesses: Business[]; sections?: UserSections | null }, id: string, base: boolean): boolean {
  if (s.role === "owner" || !s.sections || ALWAYS_ON.has(id)) return base;
  const { allow, grant = [] } = s.sections;
  if (!allow.includes(id)) return false;
  if (base) return true;
  const need = NEEDS_BIZ[id];
  return grant.includes(id) && GRANTABLE.has(id) && s.role !== "viewer" && (!need || s.businesses.includes(need));
}
