import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { enqueue, Q } from "@/lib/queue";
import { db, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";

type Ctx = { params: Promise<{ id: string }> };
/** Send now: runs in the worker so a large audience doesn't block the request. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  await requireSession("owner");
  const { id } = await params;
  const [c] = await db().update(schema.campaigns).set({ status: "scheduled", scheduledAt: new Date() })
    .where(and(eq(schema.campaigns.id, id), eq(schema.campaigns.status, "draft"))).returning();
  if (!c) throw new HttpError(409, "Эта рассылка уже отправлена или отправляется");
  await enqueue(Q.sendCampaign, { campaignId: id }, { singletonKey: `campaign:${id}` });
  return json({ ok: true });
});
