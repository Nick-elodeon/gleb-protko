import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { userActor } from "@/lib/mutate";
import { triageConversation } from "@/lib/messaging/triage";
import { summarizeThread } from "@/lib/messaging/summary";
import { markReview } from "@/lib/messaging/review";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("triage") }),
  z.object({ action: z.literal("summary") }),
  z.object({ action: z.literal("summary_review"), runId: z.string().uuid(), verdict: z.enum(["accepted", "rejected"]) }),
]);
type Ctx = { params: Promise<{ id: string }> };

/** AI helpers of a dialog (package 5A): prepare a reply draft, summarise the thread, rate the summary. Nothing is sent. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Диалог");
  const b = await parseBody(req, Body);
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, id));
  if (!conv) throw new NotFound("Диалог не найден");
  assertCan(s, "entity.write", { type: "conversation", business: conv.business });
  const actor = userActor(s.userId);
  if (b.action === "triage") return json({ result: await triageConversation(id, actor, { force: true }) });
  if (b.action === "summary") return json({ result: await summarizeThread(id, actor) });
  await markReview(b.runId, b.verdict);
  return json({ ok: true });
});
