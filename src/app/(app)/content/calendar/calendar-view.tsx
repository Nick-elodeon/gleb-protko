import { and, gte, lt, inArray, ne } from "drizzle-orm";
import { addDays, startOfWeek } from "date-fns";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { fmt } from "@/lib/format";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { env } from "@/lib/env";
import { getBrand } from "@/lib/posts";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { upcomingOccasions, rigaToday } from "@/lib/content-core/seasonal";
import { chipOf } from "@/lib/content/publish/queue-view";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { parseIdeaEngineMeta } from "@/lib/content/ie/schema";
import { monthCells, shiftMonth } from "@/lib/content/d/calendar-move";
import { t } from "@/i18n";
import { PlanCalendar, type CalCard } from "./plan-calendar";

const STATUS_DOT: Record<string, string> = { draft: "bg-stone-3", ready: "bg-ink-2", pending_approval: "bg-warn", generating: "bg-ink-2", published: "bg-ok", scheduled: "bg-ink-2", approved: "bg-ok", publishing: "bg-primary", failed: "bg-bad", rejected: "bg-stone-3" };
const POST_STATUSES = ["draft", "generating", "ready", "pending_approval", "scheduled", "approved", "publishing", "published", "failed", "rejected"] as const;

/**
 * Календарь контента: посты и идеи плана, неделя (по часам) или месяц, перетаскивание мышью и пальцем (plan-calendar.tsx).
 * С 20.11 живёт на `/content/plan?view=calendar` (`base` — куда ведут стрелки); `/content/calendar` — редирект.
 * `?mode=month&m=<сдвиг месяцев>` — месяц, иначе `?w=<сдвиг недель>` — неделя.
 */
export async function CalendarView({ sp, base = "/content/plan?view=calendar&" }: { sp: { w?: string; m?: string; mode?: string }; base?: string }) {
  const tz = env().TZ_BUSINESS;
  const mode: "week" | "month" = sp.mode === "month" ? "month" : "week";
  const todayYmd = fmt(new Date(), "yyyy-MM-dd");
  let days: string[], from: Date, to: Date, offset: number;
  if (mode === "month") {
    offset = Number(sp.m ?? 0) || 0;
    const ym = shiftMonth(todayYmd.slice(0, 7), offset);
    days = monthCells(ym);
    from = fromZonedTime(`${days[0]}T00:00:00`, tz);
    to = fromZonedTime(`${days[days.length - 1]}T23:59:59.999`, tz);
  } else {
    offset = Number(sp.w ?? 0) || 0;
    const monday = addDays(startOfWeek(toZonedTime(new Date(), tz), { weekStartsOn: 1 }), offset * 7);
    from = fromZonedTime(monday, tz); to = fromZonedTime(addDays(monday, 7), tz);
    days = Array.from({ length: 7 }, (_, i) => fmt(fromZonedTime(addDays(monday, i), tz), "yyyy-MM-dd"));
  }
  const scope = await getScope();
  const session = await getSession();
  const biz = scopeBiz(scope);
  const flags = await loadFeatureFlags();
  const planOn = flags["content.plan"] === true;
  const canWrite = biz.some((b) => can(session, "content.write", { business: b }));

  const posts = await db().select().from(schema.posts).where(and(inArray(schema.posts.business, biz), inArray(schema.posts.status, [...POST_STATUSES]), gte(schema.posts.scheduledAt, from), lt(schema.posts.scheduledAt, to)));
  const published = await db().select().from(schema.posts).where(and(inArray(schema.posts.business, biz), inArray(schema.posts.status, ["published"]), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to)));
  const all = [...new Map([...posts, ...published].map((p) => [p.id, p])).values()];

  // With the plan on: ideas without a post (the post itself stands for an idea that has one) and the Threads texts of the days.
  const ideaRows = planOn ? await db().select().from(schema.contentIdeas).where(and(
    ne(schema.contentIdeas.status, "dropped"), gte(schema.contentIdeas.plannedAt, from), lt(schema.contentIdeas.plannedAt, to),
  )).then((rows) => rows.filter((i) => i.business === null ? biz.length > 1 : biz.includes(i.business))) : [];
  const ideas = ideaRows.filter((i) => i.source !== "threads" && i.postId === null && (i.status === "new" || i.status === "planned"));
  const threadsByDay = new Map<string, string[]>();
  for (const r of ideaRows.filter((i) => i.source === "threads")) {
    const d = fmt(r.plannedAt!, "yyyy-MM-dd");
    threadsByDay.set(d, [...(threadsByDay.get(d) ?? []), r.title]);
  }

  const dels = all.length ? await db().select().from(schema.publicationDeliveries).where(inArray(schema.publicationDeliveries.postId, all.map((p) => p.id))) : [];
  const chipsOf = (id: string) => dels.filter((d) => d.postId === id && d.status !== "cancelled").map(chipOf);
  const label = { story: t("content.calendarView.storis"), post: t("content.calendarView.post"), carousel: t("content.calendarView.karusel"), reel: "Reels" } as const;

  const cards: CalCard[] = [
    ...all.map((p): CalCard => {
      const at = (p.scheduledAt ?? p.publishedAt)!;
      const title = ((p.format === "story" ? "" : p.caption) || p.brief || "").split("\n").map((x) => x.trim()).find(Boolean)?.slice(0, 80) || label[p.format];
      return {
        kind: "post", id: p.id, status: p.status, date: fmt(at, "yyyy-MM-dd"), time: fmt(at, "HH:mm"), title, format: p.format, business: p.business,
        dot: STATUS_DOT[p.status] ?? "bg-stone-3", error: p.status === "failed" ? p.error : null,
        canApprove: can(session, "approval.decide", { type: "post", business: p.business, authorId: session?.role === "owner" ? null : p.createdBy }),
        chips: chipsOf(p.id).map((c) => ({ id: c.id, label: c.label, word: c.word, tone: c.tone })),
      };
    }),
    ...ideas.map((i): CalCard => ({
      kind: "idea", id: i.id, status: i.status, date: fmt(i.plannedAt!, "yyyy-MM-dd"), time: fmt(i.plannedAt!, "HH:mm"), title: i.title, format: i.format as CalCard["format"],
      business: i.business, dot: "bg-stone-3", hook: i.hook, postId: i.postId, canApprove: false, chips: [], ie: parseIdeaEngineMeta(i.details),
    })),
  ];

  // free posting slots of the brand (week only): a slot is not free when a card already takes that time
  const brands = await Promise.all(biz.map((b) => getBrand(b)));
  const slots = mode === "week" ? days.flatMap((d) => {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    const used = new Set(cards.filter((c) => c.date === d).map((c) => c.time));
    return brands.flatMap((br, bi) => br.postingSlots.filter((s) => s.weekday === wd && !used.has(s.time)).map((s) => ({ date: d, time: s.time, format: s.format, business: biz[bi] })));
  }).filter((s, i, arr) => arr.findIndex((x) => x.date === s.date && x.time === s.time && x.format === s.format) === i) : [];

  const occasions = planOn ? upcomingOccasions(rigaToday(), 120, 40).map((o) => ({ id: o.id, date: fmt(o.date, "yyyy-MM-dd"), name: o.name.ru })).filter((o) => days.includes(o.date)) : [];
  const href = (q: string) => `${base}${q}`;
  const rangeLabel = mode === "month"
    ? new Date(`${days[10]}T12:00:00Z`).toLocaleDateString("ru-RU", { month: "long", year: "numeric" })
    : `${fmt(from, "d MMM")} — ${fmt(addDays(to, -1), "d MMM")}`;

  return (
    <PlanCalendar
      mode={mode} days={days} today={todayYmd} rangeLabel={rangeLabel} cards={cards} slots={slots} occasions={occasions}
      threads={[...threadsByDay.entries()].map(([date, titles]) => ({ date, titles }))} canWrite={canWrite} planOn={planOn}
      nav={{
        prev: href(mode === "month" ? `mode=month&m=${offset - 1}` : `w=${offset - 1}`),
        next: href(mode === "month" ? `mode=month&m=${offset + 1}` : `w=${offset + 1}`),
        today: offset !== 0 ? href(mode === "month" ? "mode=month" : "") : null,
        week: href(""), month: href("mode=month"),
      }}
    />
  );
}
