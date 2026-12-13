import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { route, json, parseBody } from "@/lib/http";
import { requireSession, HttpError } from "@/lib/auth";
import { assertBiz } from "@/lib/auth/biz-guard";
import { db, schema } from "@/lib/db";
import { parseRigaLocal } from "@/lib/time";
import { getIdea, createIdea, dropIdea, deleteIdea } from "@/lib/content/d/ideas";
import { organize } from "@/lib/content/d/library";
import { logEvent } from "@/lib/posts";

/**
 * Calendar «⋯» (owner 13.12): «Копировать на дни» — the same idea or post on other days at a chosen time (a story every day at 8:00);
 * «Удалить» — an idea leaves the plan, a post goes to the deleted ones (the library «Отменить» brings it back). Nothing is published here:
 * a copied post is a draft / «Готов» with its own approval, never scheduled by itself.
 */
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("copy"), ideaId: z.string().uuid().optional(), postId: z.string().uuid().optional(), dates: z.array(Ymd).min(1).max(31), time: z.string().regex(/^\d{2}:\d{2}$/) }),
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

  const at = (d: string) => parseRigaLocal(`${d}T${b.time}`);
  if (b.ideaId) {
    const idea = await getIdea(s, b.ideaId);
    let n = 0;
    for (const d of b.dates) {
      await createIdea(s, { title: idea.title, format: idea.format as never, pillar: idea.pillar ?? undefined, hook: idea.hook ?? "", cta: idea.cta ?? "", business: idea.business as never, date: d, time: b.time, details: { timeSet: true, copiedFrom: idea.id } } as never);
      n++;
    }
    return json({ ok: true, created: n });
  }

  const [p] = await db().select().from(schema.posts).where(and(eq(schema.posts.id, b.postId!), isNull(schema.posts.deletedAt)));
  if (!p) throw new HttpError(404, "Пост не найден.");
  assertBiz(s, p.business);
  const [ver] = p.currentVersion ? await db().select().from(schema.postVersions).where(and(eq(schema.postVersions.postId, p.id), eq(schema.postVersions.version, p.currentVersion))) : [];
  const status = LIVE.has(p.status) || p.status === "pending_approval" ? (p.outputAssetIds.length ? "ready" : "draft") : p.status === "generating" ? "draft" : p.status;
  let n = 0;
  for (const d of b.dates) {
    const { id: _id, createdAt: _c, updatedAt: _u, publishedAt: _p, igMediaIds: _ig, igPermalink: _pl, telegramMessageId: _tm, approvedBy: _a, launchKey: _l, archivedAt: _ar, deletedAt: _d, ideaId: _i, error: _e, attempts: _at, ...rest } = p;
    void _id; void _c; void _u; void _p; void _ig; void _pl; void _tm; void _a; void _l; void _ar; void _d; void _i; void _e; void _at;
    const [copy] = await db().insert(schema.posts).values({ ...rest, status: status as never, scheduledAt: at(d), createdBy: s.userId, updatedAt: new Date() } as never).returning({ id: schema.posts.id });
    if (ver) {
      const { id: _vid, postId: _vp, createdAt: _vc, ...v } = ver;
      void _vid; void _vp; void _vc;
      await db().insert(schema.postVersions).values({ ...v, postId: copy.id } as never);
    }
    await logEvent(copy.id, "copied", `Копия поста ${p.id.slice(0, 8)} на ${d} ${b.time}`, s.name || "web");
    n++;
  }
  return json({ ok: true, created: n });
});
