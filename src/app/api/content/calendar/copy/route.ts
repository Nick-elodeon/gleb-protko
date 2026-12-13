import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { route, json, parseBody } from "@/lib/http";
import { requireSession, HttpError } from "@/lib/auth";
import { assertBiz } from "@/lib/auth/biz-guard";
import { db, schema } from "@/lib/db";
import { getIdea, createIdea, dropIdea, deleteIdea } from "@/lib/content/d/ideas";
import { organize } from "@/lib/content/d/library";
import { SeriesSpecSchema } from "@/lib/content/series/schema";
import { SERIES_MAX_POSTS, expandSeries, seriesProblem, wallToInstant } from "@/lib/content/series/rule";
import { copyPostRow, createSeries } from "@/lib/content/series/service";
import { logEvent } from "@/lib/posts";

/**
 * Calendar «⋯» (owner 13.12): «Копировать на дни» — the same idea or post on other days at a chosen time (a story every day at 8:00);
 * «Удалить» — an idea leaves the plan, a post goes to the deleted ones (the library «Отменить» brings it back). Nothing is published here:
 * a copied post is a draft / «Готов» with its own approval, never scheduled by itself.
 */
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("copy"), ideaId: z.string().uuid().optional(), postId: z.string().uuid().optional(), dates: z.array(Ymd).min(1).max(SERIES_MAX_POSTS), time: z.string().regex(/^\d{2}:\d{2}$/),
    /** Stage 2: the same picker as «Когда выйдет» — a rule («Повторять») or chosen days; the copies of a post become a series (↻, «⋯» scopes). */
    spec: SeriesSpecSchema.optional(),
  }),
  z.object({ action: z.literal("delete"), ideaId: z.string().uuid().optional(), postId: z.string().uuid().optional() }),
]);

const LIVE = new Set(["approved", "scheduled", "publishing", "published", "partial"]);

export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const b = await parseBody(req, Body);
  if (!b.ideaId === !b.postId) throw new HttpError(400, "Укажите идею или пост.");

  if (b.action === "delete") {
    if (b.ideaId) {
      const idea = await getIdea(s, b.ideaId);
      if (idea.status !== "dropped") await dropIdea(s, idea.id);
      // an idea with a post draft stays among «Убранные» (its draft is kept); one without is deleted for good
      try { await deleteIdea(s, idea.id); } catch { /* kept as «убранная» */ }
      return json({ ok: true, removed: 1 });
    }
    const r = await organize(s, [b.postId!], { op: "delete" });
    if (!r.changed) throw new HttpError(409, r.note ?? "Этот пост удалить нельзя.");
    return json({ ok: true, removed: 1 });
  }

  if (b.ideaId) {
    const idea = await getIdea(s, b.ideaId);
    if (b.spec && seriesProblem(b.spec)) throw new HttpError(400, "Даты указаны неверно.");
    const days = b.spec ? expandSeries(b.spec) : b.dates.map((date) => ({ date, time: b.time }));
    let n = 0;
    for (const d of days) {
      await createIdea(s, { title: idea.title, format: idea.format as never, pillar: idea.pillar ?? undefined, hook: idea.hook ?? "", cta: idea.cta ?? "", business: idea.business as never, date: d.date, time: d.time, details: { timeSet: true, copiedFrom: idea.id } } as never);
      n++;
    }
    return json({ ok: true, created: n });
  }

  const [p] = await db().select().from(schema.posts).where(and(eq(schema.posts.id, b.postId!), isNull(schema.posts.deletedAt)));
  if (!p) throw new HttpError(404, "Пост не найден.");
  assertBiz(s, p.business);
  // the copies of a post are one series of their own (each its own post with its own approval; nothing is scheduled by itself)
  const spec = b.spec ?? { mode: "dates" as const, dates: b.dates, time: b.time };
  if (seriesProblem(spec)) throw new HttpError(400, "Даты указаны неверно.");
  const first = expandSeries(spec)[0];
  if (!first) throw new HttpError(400, "Выберите хотя бы одну дату.");
  const copyId = await copyPostRow(p, wallToInstant(first.date, first.time), { userId: s.userId });
  await logEvent(copyId, "copied", `Копия поста ${p.id.slice(0, 8)} с ${first.date} ${first.time}`, s.name || "web");
  const r = await createSeries(s, copyId, { spec, approve: false });
  return json({ ok: true, created: r.created, later: r.later, seriesId: r.seriesId });
});

