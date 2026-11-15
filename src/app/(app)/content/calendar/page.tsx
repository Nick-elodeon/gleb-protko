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

export const dynamic = "force-dynamic";

const STATUS_DOT: Record<string, string> = { draft: "bg-stone-3", ready: "bg-info", pending_approval: "bg-warn", generating: "bg-info", published: "bg-ok", scheduled: "bg-info", approved: "bg-ok", publishing: "bg-primary", failed: "bg-bad" };

export default async function Calendar({ searchParams }: { searchParams: Promise<{ w?: string }> }) {
  const sp = await searchParams;
  const tz = env().TZ_BUSINESS;
  const offset = Number(sp.w ?? 0) || 0;
  const monday = addDays(startOfWeek(toZonedTime(new Date(), tz), { weekStartsOn: 1 }), offset * 7);
  const from = fromZonedTime(monday, tz), to = fromZonedTime(addDays(monday, 7), tz);
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const brand = await getBrand(scope === "homestory" ? "homestory" : "polar");
  const posts = await db().select().from(schema.posts).where(and(
    inArray(schema.posts.business, biz),
    inArray(schema.posts.status, ["draft", "generating", "ready", "pending_approval", "scheduled", "approved", "publishing", "published", "failed"]),
    gte(schema.posts.scheduledAt, from), lt(schema.posts.scheduledAt, to),
  ));
  const published = await db().select().from(schema.posts).where(and(inArray(schema.posts.business, biz), inArray(schema.posts.status, ["published"]), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to)));
  const all = [...new Map([...posts, ...published].map((p) => [p.id, p])).values()];

  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const label = { story: "Сторис", post: "Пост", carousel: "Карусель", reel: "Reels" } as const;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Пунктир: свободные слоты из бренд-кита. Нажмите на слот: откроется создание поста с этой датой и форматом.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/content/studio" className="btn-primary px-3">Новый пост</Link>
          <Link href="/decisions?kind=post.publish" className="btn-ghost px-3">На согласовании</Link>
          <Link href={`/content/calendar?w=${offset - 1}`} className="btn-ghost px-3">←</Link>
          <span className="text-sm font-bold">{fmt(from, "d MMM")} — {fmt(addDays(to, -1), "d MMM")}</span>
          <Link href={`/content/calendar?w=${offset + 1}`} className="btn-ghost px-3">→</Link>
        </div>
      </header>
      <div className="grid gap-3 md:grid-cols-7">
        {days.map((d) => {
          const key = fmt(fromZonedTime(d, tz), "yyyy-MM-dd");
          const items = all.filter((p) => fmt((p.scheduledAt ?? p.publishedAt)!, "yyyy-MM-dd") === key)
            .sort((a, b) => (a.scheduledAt ?? a.publishedAt!).getTime() - (b.scheduledAt ?? b.publishedAt!).getTime());
          const usedTimes = new Set(items.map((p) => fmt((p.scheduledAt ?? p.publishedAt)!, "HH:mm")));
          const slots = brand.postingSlots.filter((s) => s.weekday === d.getDay() && !usedTimes.has(s.time));
          const isToday = key === fmt(new Date(), "yyyy-MM-dd");
          return (
            <div key={key} className={clsx("card min-h-40 p-2.5", isToday && "border-primary")}>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <span className="text-xs font-bold uppercase text-muted">{fmt(fromZonedTime(d, tz), "EEE")}</span>
                <span className={clsx("num text-sm", isToday && "text-primary")}>{fmt(fromZonedTime(d, tz), "d")}</span>
              </div>
              <div className="space-y-1.5">
                {items.map((p) => (
                  <Link key={p.id} href={`/content/posts/${p.id}`} className="flex items-center gap-1.5 rounded-lg bg-stone-2 px-2 py-1.5 text-xs hover:bg-primary/10">
                    <span className={clsx("h-2 w-2 shrink-0 rounded-full", STATUS_DOT[p.status] ?? "bg-stone-3")} />
                    <span className="num font-bold">{fmt((p.scheduledAt ?? p.publishedAt)!, "HH:mm")}</span>
                    <Icon name={p.format} className="h-3.5 w-3.5 text-ink" />
                    <span className="truncate">{label[p.format]}</span>
                  </Link>
                ))}
                {slots.map((s, i) => (
                  <Link key={i} href={`/content/studio?new=1&at=${key}T${s.time}&format=${s.format}`} className="flex items-center gap-1.5 rounded-lg border border-dashed border-line px-2 py-1.5 text-xs text-muted hover:border-primary hover:text-primary">
                    <span className="num font-bold">{s.time}</span><Icon name={s.format} className="h-3.5 w-3.5" /><span>{label[s.format]}</span>
                  </Link>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-info" />Запланирован</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-ok" />Опубликован</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-bad" />Ошибка</span>
      </div>
    </div>
  );
}
