import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { PageHeader } from "@/components/ui";
import {
  canWriteFeedback, DEFAULT_FILTERS, feedbackStats, googleReviewUrl, listFeedback, loadCard, parseFilters, type Filters,
} from "@/lib/feedback";
import { FeedbackBoard, type RowView } from "./board";
import { FilterForm } from "./filters";
import { ReviewUrls } from "./review-urls";
import { Stats } from "./stats";
import { getSetting } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Отзывы" };

type SP = Record<string, string | string[] | undefined>;

function qs(f: Filters, extra: Record<string, string> = {}) {
  const q = new URLSearchParams();
  if (f.business) q.set("business", f.business);
  if (f.rating) q.set("rating", f.rating);
  if (f.status) q.set("status", f.status);
  if (f.period === "custom") { if (f.from) q.set("from", f.from); if (f.to) q.set("to", f.to); } else if (f.period !== DEFAULT_FILTERS.period) q.set("period", f.period);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}

/** «Маркетинг → Отзывы»: ratings from /f/<token> and typed in by hand; a card opens in a side sheet (`?open=<id>`). */
export default async function FeedbackPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requireSession("viewer");
  const sp = await searchParams;
  const scope = await getScope();
  const parsed = parseFilters(sp);
  // The sidebar scope switch narrows the list when the filter is not chosen.
  const f: Filters = { ...parsed, business: parsed.business || (scope === "all" ? "" : scope) };
  const [rows, stats] = await Promise.all([listFeedback(s, f), feedbackStats(s, f)]);
  const openId = typeof sp.open === "string" ? sp.open : null;
  const card = openId ? await loadCard(s, openId) : null;
  const owner = can(s, "integration.manage");
  const urls = owner ? { polar: (await getSetting("polar.reviewUrl")) || "", homestory: (await getSetting("homestory.reviewUrl")) || "" } : null;
  const googleSet = { polar: !!(await googleReviewUrl("polar")), homestory: !!(await googleReviewUrl("homestory")) };
  const items: RowView[] = rows.map((r) => ({
    id: r.id, rating: r.rating, text: r.text, contactName: r.contactName, business: r.business, source: r.source, status: r.status,
    createdAt: r.createdAt.toISOString(), hasTask: !!r.taskId, publicOk: r.publicOk, href: `/feedback?${qs(f, { open: r.id })}`,
  }));
  const filtered = Boolean(parsed.business || parsed.rating || parsed.status || parsed.period !== DEFAULT_FILTERS.period);
  const canWrite = s.businesses.some((b) => canWriteFeedback(s, b));

  return (
    <div className="mx-auto max-w-[1000px]">
      <PageHeader title="Отзывы" sub="Оценки клиентов после визита и заказа. Низкие оценки сами ставят задачу «Позвонить»." />
      <FilterForm f={f} businesses={s.businesses} />
      <Stats stats={stats} />
      <FeedbackBoard
        items={JSON.parse(JSON.stringify(items))} filtered={filtered} resetHref="/feedback" openId={openId}
        card={card ? JSON.parse(JSON.stringify(card)) : null} canWrite={canWrite && !!card && canWriteFeedback(s, card.row.business)}
        canAdd={canWrite} businesses={s.businesses} closeHref={`/feedback${qs(f) ? `?${qs(f)}` : ""}`} googleSet={googleSet}
      />
      {urls && <ReviewUrls urls={urls} />}
      <p className="mt-6 text-sm text-muted">
        Ссылку на Google получает каждый, кто поставил оценку, и низкую тоже. Просьбы оценить уходят через «К отправке»:{" "}
        <Link href="/decisions?kind=outbox" className="underline">открыть</Link>.
      </p>
    </div>
  );
}
