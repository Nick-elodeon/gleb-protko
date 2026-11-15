/**
 * Badge for booking cards (day list, booking sheet, client card): one query for all contacts, gated by `health.badge.read`.
 * A role without the right gets `health: undefined` — the card shows nothing, not even «нет анкеты».
 */
import { getSession } from "../auth";
import { ymd } from "../time";
import { canSeeBadge } from "./access";
import { healthBadges, type HealthBadge } from "./service";

export type WithHealth = { health?: HealthBadge; healthExpired?: boolean };

export async function attachHealth<T extends { contactId: string | null; startsAt: string }>(cards: T[]): Promise<(T & WithHealth)[]> {
  const session = await getSession();
  if (!canSeeBadge(session) || !cards.length) return cards;
  const infos = await healthBadges(cards.map((c) => c.contactId).filter((x): x is string => !!x));
  return cards.map((c) => {
    if (!c.contactId) return c;
    const i = infos.get(c.contactId);
    // valid on the visit date, not only today
    const lapsed = !i || i.badge === "none" || (i.validUntil !== null && i.validUntil < ymd(new Date(c.startsAt)));
    return { ...c, health: lapsed ? "none" : i.badge, healthExpired: lapsed && !!i?.validUntil };
  });
}
