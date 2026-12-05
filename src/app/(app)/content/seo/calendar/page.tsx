import Link from "next/link";
import { can } from "@/lib/auth/can";
import { SeoCalendar } from "@/components/seo/calendar";
import { searchPage, BIZ_LABEL } from "@/lib/search/page";
import { calendarView } from "@/lib/search/calendar";
import { keyQueries } from "@/lib/search/rivals";

export const dynamic = "force-dynamic";

/** «SEO → Календарь»: the topic plan of one business from its keywords, demand and positions. */
export default async function SeoCalendarPage({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  const sp = await searchParams;
  const { s, business } = await searchPage(sp.biz);
  const [view, keys] = await Promise.all([calendarView(s, business), keyQueries(business, 1)]);
  return (
    <div>
      {s.businesses.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-2">{s.businesses.map((b) => <Link key={b} href={`/content/seo/calendar?biz=${b}`} aria-current={b === business ? "page" : undefined} className={b === business ? "btn btn-primary btn-sm" : "btn btn-sm"}>{BIZ_LABEL[b]}</Link>)}</div>
      )}
      <SeoCalendar key={business} business={business} initial={{ topics: view.topics, today: view.today, updatedAt: view.updatedAt }} canWrite={can(s, "content.write", { business })} demandReady={keys.length > 0} />
    </div>
  );
}
