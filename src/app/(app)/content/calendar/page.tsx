import { CalendarView } from "./calendar-view";

export const dynamic = "force-dynamic";

/** `/content/calendar` redirects to `/content/plan?view=calendar` (next.config); the page stays for direct renders. */
export default async function Calendar({ searchParams }: { searchParams: Promise<{ w?: string }> }) {
  return <CalendarView sp={await searchParams} base="/content/calendar?" />;
}
