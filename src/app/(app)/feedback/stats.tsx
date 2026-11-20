import type { FeedbackStats } from "@/lib/feedback";

/** Average rating, share of bad ones (≤3) and the spread over the chosen business and period. */
export function Stats({ stats }: { stats: FeedbackStats }) {
  const max = Math.max(1, ...stats.byRating);
  return (
    <section className="card mb-4 grid gap-4 p-4 sm:grid-cols-[auto_1fr]" aria-label="Итоги за период">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 sm:gap-x-8">
        <div><dt className="label !mb-0.5">Средняя оценка</dt><dd className="num text-[26px] font-bold leading-none">{stats.avg === null ? "—" : stats.avg.toString().replace(".", ",")}<span className="text-[14px] font-normal text-muted"> из 5</span></dd></div>
        <div><dt className="label !mb-0.5">Оценок</dt><dd className="num text-[26px] font-bold leading-none">{stats.count}</dd></div>
        <div><dt className="label !mb-0.5">Плохих (1–3)</dt><dd className={`num text-[26px] font-bold leading-none ${stats.lowShare && stats.lowShare >= 20 ? "text-bad-text" : ""}`}>{stats.lowShare === null ? "—" : `${stats.lowShare}%`}<span className="text-[14px] font-normal text-muted">{stats.count ? ` · ${stats.lowCount}` : ""}</span></dd></div>
        <div><dt className="label !mb-0.5">Не закрыто</dt><dd className="num text-[26px] font-bold leading-none">{stats.open}</dd></div>
      </dl>
      <ul className="space-y-1 text-[13px]" aria-label="Сколько каких оценок">
        {[5, 4, 3, 2, 1].map((n) => (
          <li key={n} className="flex items-center gap-2">
            <span className="num w-8 shrink-0 text-muted">{n} ★</span>
            <span className="h-2 flex-1 overflow-hidden rounded-full bg-stone-2"><span className={`block h-full rounded-full ${n <= 3 ? "bg-bad/70" : "bg-ok/70"}`} style={{ width: `${(stats.byRating[n - 1] / max) * 100}%` }} /></span>
            <span className="num w-6 shrink-0 text-right text-muted">{stats.byRating[n - 1]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
