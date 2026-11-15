import { and, desc, eq, isNull } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";

/** GET /api/notifications?open=1 — последние уведомления текущего пользователя (50). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const open = new URL(req.url).searchParams.get("open") === "1";
  const n = schema.notifications;
  const rows = await db().select().from(n).where(and(eq(n.userId, s.userId), open ? isNull(n.resolvedAt) : undefined)).orderBy(desc(n.createdAt)).limit(50);
  return json({ notifications: rows });
});
