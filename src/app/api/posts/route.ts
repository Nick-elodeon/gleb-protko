import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { assertAssetsOfBusiness, createPost } from "@/lib/posts";
import { aiReady } from "@/lib/ai";
import { assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  format: z.enum(["story", "post", "carousel", "reel"]),
  language: z.enum(["lv", "ru", "en"]).optional(),
  brief: z.string().max(4000).default(""),
  assetIds: z.array(z.string().uuid()).max(20).default([]),
  hypothesisId: z.string().uuid().nullish(),
  ideaId: z.string().uuid().nullish(),
  business: z.enum(["polar", "homestory"]).default("polar"),
  /** false = manual mode: create an empty draft, no AI job */
  autoGenerate: z.boolean().optional(),
  scheduledAt: z.string().datetime({ offset: true }).nullish(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  assertBiz(s, b.business);
  // never mix brands: photos and videos of the other business are refused, not silently dropped (the person sees which choice to fix)
  await assertAssetsOfBusiness(b.business, b.assetIds);
  const { db, schema } = await import("@/lib/db");
  const { and, eq, isNull } = await import("drizzle-orm");
  // An idea that already became a post gives that post back (no duplicates from a double click or a second device).
  if (b.ideaId) {
    const [idea] = await db().select({ postId: schema.contentIdeas.postId }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, b.ideaId));
    if (idea?.postId) {
      const [ex] = await db().select({ id: schema.posts.id, status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, idea.postId));
      if (ex) return json({ id: ex.id, manual: ex.status === "draft", existing: true });
    }
  }
  // Without an AI key a generation job can never finish: always create a manual draft.
  const auto = (await aiReady()) && b.autoGenerate !== false;
  const post = await createPost({ ...b, autoGenerate: auto, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null, userId: s.userId });
  if (b.ideaId) {
    // the idea ↔ post link both ways, the idea goes «в работе» (it becomes «Сделано» when the post is published)
    const [won] = await db().update(schema.contentIdeas).set({ used: true, postId: post.id, status: "in_work", updatedAt: new Date() })
      .where(and(eq(schema.contentIdeas.id, b.ideaId), isNull(schema.contentIdeas.postId))).returning({ id: schema.contentIdeas.id });
    if (won) await db().update(schema.posts).set({ ideaId: b.ideaId }).where(eq(schema.posts.id, post.id));
    else {
      // lost the race to another request: that one's post stays, ours goes away
      const [idea] = await db().select({ postId: schema.contentIdeas.postId }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, b.ideaId));
      if (idea?.postId && idea.postId !== post.id) {
        await db().delete(schema.posts).where(eq(schema.posts.id, post.id)).catch(() => undefined);
        return json({ id: idea.postId, manual: false, existing: true });
      }
      await db().update(schema.contentIdeas).set({ used: true }).where(eq(schema.contentIdeas.id, b.ideaId));
    }
  }
  return json({ id: post.id, manual: !auto });
});
