import { NextResponse } from "next/server";
import { desc, inArray, like, and } from "drizzle-orm";
import { route } from "@/lib/http";
import { requireSession } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { phaseOf } from "@/lib/content/carousel/pipeline";
import { livePost } from "@/lib/content/live-posts";

const MAX_IDS = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Where a carousel is by its last phase (the studio's strip says the same words): brief 10, compose 35, images 65, checks 90. */
const PERCENT: Record<string, number> = { brief: 10, compose: 35, images: 65, checks: 90, done: 100 };

/** GET /api/content/calendar/progress?ids=a,b — how far each carousel in the making is (a post that is no longer being made is `done`). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const ids = (new URL(req.url).searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter((x) => UUID.test(x)).slice(0, MAX_IDS);
  if (!ids.length) return NextResponse.json({ items: [] });
  const P = schema.posts;
  const posts = await db().select({ id: P.id, status: P.status, business: P.business }).from(P).where(and(inArray(P.id, ids), livePost()));
  const mine = posts.filter((p) => s.businesses.includes(p.business));
  const making = mine.filter((p) => p.status === "generating");
  const events = making.length ? await db().select({ postId: schema.postEvents.postId, type: schema.postEvents.type, at: schema.postEvents.createdAt }).from(schema.postEvents)
    .where(and(inArray(schema.postEvents.postId, making.map((p) => p.id)), like(schema.postEvents.type, "carousel.%"))).orderBy(desc(schema.postEvents.createdAt)) : [];
  const last = new Map<string, string>();
  for (const e of events) if (!last.has(e.postId)) last.set(e.postId, phaseOf(e.type) ?? "");
  const items = mine.map((p) => {
    if (p.status !== "generating") return { id: p.id, progress: 100, done: true };
    const phase = last.get(p.id) ?? "brief";
    return { id: p.id, progress: PERCENT[phase] ?? 10, done: false };
  });
  return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
});
