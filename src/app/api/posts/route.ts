import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createPost } from "@/lib/posts";

const Body = z.object({
  format: z.enum(["story", "post", "carousel", "reel"]),
  language: z.enum(["lv", "ru", "en"]).optional(),
  brief: z.string().max(4000).default(""),
  assetIds: z.array(z.string().uuid()).max(20).default([]),
  hypothesisId: z.string().uuid().nullish(),
  ideaId: z.string().uuid().nullish(),
  business: z.enum(["polar", "homestory"]).default("polar"),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  const post = await createPost({ ...b, userId: s.userId });
  if (b.ideaId) {
    const { db, schema } = await import("@/lib/db");
    const { eq } = await import("drizzle-orm");
    await db().update(schema.contentIdeas).set({ used: true }).where(eq(schema.contentIdeas.id, b.ideaId));
  }
  return json({ id: post.id });
});
