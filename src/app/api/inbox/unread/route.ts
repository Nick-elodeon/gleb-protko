import { and, eq, gt, inArray, isNotNull, max, or, sql } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { clampScope, scopeBiz } from "@/lib/scope";

/**
 * The little poll behind the tab title «(12) Входящие · Gleb Protko» and the sound: how many open conversations of the person's businesses wait
 * for an answer (the same definition as the «Входящие» badge), and the time of the newest inbound among them (`latest` moves → a new message).
 * Counts only; never any text of a message. A person without the inbox gets zeros.
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (!can(s, "nav.inbox")) return json({ count: 0, latest: null });
  const cookie = /(?:^|;\s*)gp_scope=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
  const biz = scopeBiz(clampScope(cookie ?? undefined, s.businesses));
  const cv = schema.conversations;
  const [r] = await db().select({ n: sql<number>`count(*)::int`, latest: max(cv.lastMessageAt) }).from(cv)
    .where(and(inArray(cv.business, biz), eq(cv.status, "open"), or(gt(cv.unread, 0), isNotNull(cv.slaDueAt))));
  return json({ count: r?.n ?? 0, latest: r?.latest ? r.latest.toISOString() : null });
});
