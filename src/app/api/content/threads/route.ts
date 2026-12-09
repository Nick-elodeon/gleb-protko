import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { dSession, bizParam } from "../_d";
import { assertContent, assertScope } from "@/lib/content/d/access";
import { UserError } from "@/lib/crm/errors";
import { approveThreadsPost, editThreadsPost, generateThreadsWeek, listThreadsWeek, publishThreadsPost, removeThreadsPost } from "@/lib/content/d/threads-week";
import { isMonday, mondayOf, threadsLanguages, threadsPostKinds } from "@/lib/content/threads-rules";

/** «Собрать неделю» writes eleven posts with the model (about two minutes): the request may run that long. */
export const maxDuration = 300;

const Biz = z.enum(["polar", "homestory"]);
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Id = z.string().uuid();

/** GET /api/content/threads?business=&week=YYYY-MM-DD(Monday) — the week of «Лента Threads» of one business. */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.plan");
  const q = new URL(req.url).searchParams;
  const business = bizParam(s, q.get("business"));
  const raw = q.get("week");
  const week = raw && Ymd.safeParse(raw).success ? (isMonday(raw) ? raw : mondayOf(new Date(`${raw}T00:00:00Z`))) : mondayOf(new Date());
  return json(await listThreadsWeek(s, business, week));
});

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("generate"), business: Biz, weekStart: Ymd, language: z.enum(threadsLanguages), focus: z.string().max(600).optional() }),
  z.object({
    action: z.literal("update"), id: Id, text: z.string().max(1000).optional(), hook: z.string().max(120).optional(), kind: z.enum(threadsPostKinds).optional(), topicTag: z.string().max(60).optional(),
    pollOptions: z.array(z.string().max(60)).max(6).nullable().optional(), photoBrief: z.string().max(400).nullable().optional(), replyIdea: z.string().max(400).nullable().optional(),
  }),
  z.object({ action: z.literal("approve"), id: Id, approved: z.boolean().optional() }),
  z.object({ action: z.literal("remove"), id: Id }),
  z.object({ action: z.literal("publish"), id: Id }),
]);

export const POST = route(async (req: Request) => {
  const s = await dSession("content.plan", true);
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "generate": {
      // Permission and scope first: a person of the other business never reaches the model.
      assertContent(s, "content.write", b.business); assertScope(s, b.business);
      return json(await generateThreadsWeek(s, b));
    }
    case "update": { const { action: _a, id, ...patch } = b; return json({ post: await editThreadsPost(s, id, patch) }); }
    case "approve": return json({ post: await approveThreadsPost(s, b.id, b.approved !== false) });
    case "remove": return json(await removeThreadsPost(s, b.id));
    case "publish": return json(await publishThreadsPost(s, b.id));
    default: throw new UserError("Неизвестное действие.", 400);
  }
});
