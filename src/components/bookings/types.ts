import type { PayMode } from "@/lib/crm/bookings";
import type { HealthBadge } from "@/lib/health/service";

/** Serialisable booking row for client components (dates are ISO strings). */
export type BookingCardData = {
  id: string; startsAt: string; endsAt: string; status: string; origin: string; serviceTitle: string; resourceKey: string; guests: number; isFirstVisit: boolean;
  contactId: string | null; name: string | null; phone: string | null; payMode: PayMode | null; note: string; passLeft: number | null; hasPass: boolean;
  paidCents: number; expectCents: number; priorNoShows: number; cancelReason: string;
  /** Health badge (4C): present only for roles with `health.badge.read`; never details. */
  health?: HealthBadge; healthExpired?: boolean;
};
