import Link from "next/link";
import { and, gte, lt, inArray } from "drizzle-orm";
import { addDays, startOfWeek } from "date-fns";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { fmt } from "@/lib/format";
import clsx from "clsx";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { env } from "@/lib/env";
import { getBrand } from "@/lib/posts";
import { Icon } from "@/components/ui";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { upcomingOccasions, rigaToday } from "@/lib/content-core/seasonal";
import { chipOf } from "@/lib/content/publish/queue-view";
import { t } from "@/i18n";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { CalendarPost, DayDrop } from "./calendar-post";

const STATUS_DOT: Record<string, string> = { draft: "bg-stone-3", ready: "bg-ink-2", pending_approval: "bg-warn", generating: "bg-ink-2", published: "bg-ok", scheduled: "bg-ink-2", approved: "bg-ok", publishing: "bg-primary", failed: "bg-bad", rejected: "bg-stone-3" };

/** Неделя-календарь. С 20.11 живёт на `/content/plan?view=calendar` (`base` — куда ведут стрелки); `/content/calendar` — редирект. */
export async function CalendarView({ sp, base = "/content/plan?view=calendar&" }: { sp: { w?: string }; base?: string }) {
  const tz = env().TZ_BUSINESS;
  const offset = Number(sp.w ?? 0) || 0;
  const monday = addDays(startOfWeek(toZonedTime(new Date(), tz), { weekStartsOn: 1 }), offset * 7);
  const from = fromZonedTime(monday, tz), to = fromZonedTime(addDays(monday, 7), tz);
  const scope = await getScope();
  const session = await getSession();
  const biz = scopeBiz(scope);
  const brand = await getBrand(scope === "homestory" ? "homestory" : "polar");
  const posts = await db().select().from(schema.posts).where(and(
    inArray(schema.posts.business, biz),
    inArray(schema.posts.status, ["draft", "generating", "ready", "pending_approval", "scheduled", "approved", "publishing", "published", "failed", "rejected"]),
    gte(schema.posts.scheduledAt, from), lt(schema.posts.scheduledAt, to),
  ));
  const published = await db().select().from(schema.posts).where(and(inArray(schema.posts.business, biz), inArray(schema.posts.status, ["published"]), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to)));
  const all = [...new Map([...posts, ...published].map((p) => [p.id, p])).values()];

  // Package D: with the plan switched on, ideas of the week and season dates join the grid (additive: posts and slots are untouched).
  const planOn = (await loadFeatureFlags())["content.plan"] === true;
  const ideas = planOn ? await db().select().from(schema.contentIdeas).where(and(
    inArray(schema.contentIdeas.status, ["new", "planned"]), gte(schema.contentIdeas.plannedAt, from), lt(schema.contentIdeas.plannedAt, to),
  )).then((rows) => rows.filter((i) => i.postId === null && (i.business === null ? biz.length > 1 : biz.includes(i.business)))) : [];
  const occasions = planOn ? upcomingOccasions(rigaToday(), 120, 40) : [];
  const dels = all.length ? await db().select().from(schema.publicationDeliveries).where(inArray(schema.publicationDeliveries.postId, all.map((p) => p.id))) : [];
  const chipsOf = (id: string) => dels.filter((d) => d.postId === id && d.status !== "cancelled").map(chipOf);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const label = { story: t("content.calendarView.storis"), post: t("content.calendarView.post"), carousel: t("content.calendarView.karusel"), reel: "Reels" } as const;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">{t("content.calendarView.punktirSVremenemSvobodnoe")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/content/studio" className="btn-primary px-3">{t("content.calendarView.novyyPost")}</Link>
          <Link href="/decisions?kind=post.publish" className="btn-ghost px-3">{t("content.calendarView.naSoglasovanii")}</Link>
          <Link href={`${base}w=${offset - 1}`} className="btn-ghost px-3">←</Link>
          <span className="text-sm font-bold">{fmt(from, "d MMM")} — {fmt(addDays(to, -1), "d MMM")}</span>
          <Link href={`${base}w=${offset + 1}`} className="btn-ghost px-3">→</Link>
        </div>
      </header>
      <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7">
        {days.map((d) => {
          const key = fmt(fromZonedTime(d, tz), "yyyy-MM-dd");
          const items = all.filter((p) => fmt((p.scheduledAt ?? p.publishedAt)!, "yyyy-MM-dd") === key)
            .sort((a, b) => (a.scheduledAt ?? a.publishedAt!).getTime() - (b.scheduledAt ?? b.publishedAt!).getTime());
          // a free slot is not free when a post or a planned idea already takes that time
          const usedTimes = new Set([...items.map((p) => fmt((p.scheduledAt ?? p.publishedAt)!, "HH:mm")),
            ...ideas.filter((i) => fmt(i.plannedAt!, "yyyy-MM-dd") === key).map((i) => fmt(i.plannedAt!, "HH:mm"))]);
          const slots = brand.postingSlots.filter((s) => s.weekday === d.getDay() && !usedTimes.has(s.time));
          const isToday = key === fmt(new Date(), "yyyy-MM-dd");
          return (
            <DayDrop key={key} day={key} className={clsx("card min-h-40 p-2.5", isToday && "border-primary")}>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <span className="text-xs font-bold text-muted">{[t("content.calendarView.vs"), t("content.calendarView.pn"), t("content.calendarView.vt"), t("content.calendarView.sr"), t("content.calendarView.cht"), t("content.calendarView.pt"), t("content.calendarView.sb")][d.getDay()]}</span>
                <span className={clsx("num text-sm", isToday && "text-primary")}>{fmt(fromZonedTime(d, tz), "d")}</span>
              </div>
              <div className="space-y-1.5">
                {occasions.filter((o) => fmt(o.date, "yyyy-MM-dd") === key).map((o) => (
                  <Link key={o.id} href="/content/trends?tab=season" className="block truncate rounded-lg bg-warn/10 px-2 py-1 text-xs text-warn-text" title={o.name.ru}>{o.name.ru}</Link>
                ))}
                {ideas.filter((i) => fmt(i.plannedAt!, "yyyy-MM-dd") === key).map((i) => (
                  <Link key={i.id} href="/content/plan" className="flex items-center gap-1.5 rounded-lg border border-dashed border-ink-2/60 bg-stone-2 px-2 py-1.5 text-xs" title={t("content.calendarView.ideyaIzPlana")}>
                    <Icon name={i.format} className="h-3.5 w-3.5" /><span className="truncate">{i.title}</span>
                  </Link>
                ))}
                {items.map((p) => {
                  const at = (p.scheduledAt ?? p.publishedAt)!;
                  const title = (p.caption || p.brief || "").split("\n").map((x) => x.trim()).find(Boolean)?.slice(0, 60) || label[p.format];
                  return (
                    <CalendarPost key={p.id} p={{
                      id: p.id, format: p.format, status: p.status, time: fmt(at, "HH:mm"), iso: at.toISOString(), title, dot: STATUS_DOT[p.status] ?? "bg-stone-3",
                      canApprove: can(session, "approval.decide", { type: "post", business: p.business, authorId: session?.role === "owner" ? null : p.createdBy }),
                      chips: chipsOf(p.id).map((c) => ({ id: c.id, label: c.label, word: c.word, tone: c.tone })),
                    }} />
                  );
                })}
                {slots.map((s, i) => (
                  <Link key={i} href={`/content/studio?new=1&at=${key}T${s.time}&format=${s.format}`} className="flex items-center gap-1.5 rounded-lg border border-dashed border-line px-2 py-1.5 text-xs text-muted hover:border-primary hover:text-primary">
                    <span className="num font-bold">{s.time}</span><Icon name={s.format} className="h-3.5 w-3.5" /><span>{label[s.format]}</span>
                  </Link>
                ))}
              </div>
            </DayDrop>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-ink-2" />{t("content.common.zaplanirovan")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-ok" />{t("content.common.opublikovan")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-warn" />{t("content.calendarView.naSoglasovanii")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-bad" />{t("content.common.oshibka")}</span>
        {planOn && <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full border border-dashed border-ink-2" />{t("content.calendarView.ideyaIzPlana")}</span>}
      </div>
    </div>
  );
}
