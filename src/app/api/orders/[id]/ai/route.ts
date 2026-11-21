import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { parseMeasure } from "@/lib/messaging/measure-parse";
import { draftQuoteFromMeasure } from "@/lib/messaging/quote-draft";
import { markReview } from "@/lib/messaging/review";
import { assertOrderId } from "@/lib/auth/biz-guard";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("parse"), text: z.string().trim().min(3, "Введите текст замера").max(6000) }),
  z.object({ action: z.literal("parse_review"), runId: z.string().uuid(), verdict: z.enum(["accepted", "edited", "rejected"]) }),
  z.object({ action: z.literal("quote_draft") }),
]);
type Ctx = { params: Promise<{ id: string }> };

/** AI helpers of an order (package 5A, HomeStory): measurement text → rows; quote draft from the measurement. Nothing is saved or sent. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Заказ");
  const b = await parseBody(req, Body);
  assertCan(s, "entity.write", { type: "order", business: "homestory" });
  await assertOrderId(s, id);
  const actor = userActor(s.userId);
  if (b.action === "parse") return json({ result: await parseMeasure(id, b.text, actor) });
  if (b.action === "quote_draft") return json({ result: await draftQuoteFromMeasure(id, actor, { force: true }) });
  await markReview(b.runId, b.verdict);
  return json({ ok: true });
});
