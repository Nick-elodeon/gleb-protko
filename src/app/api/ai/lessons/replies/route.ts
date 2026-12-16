import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { assertBiz } from "@/lib/auth/biz-guard";
import { route, json, parseBody } from "@/lib/http";
import { rememberReplyRule } from "@/lib/messaging/reply-learn";

const Body = z.object({ business: z.enum(["polar", "homestory"]), rule: z.string().trim().min(4, "Напишите правило").max(300) });

/** «Чему научился ИИ → Ответы клиентам»: владелец сам добавляет правило для первых ответов клиентам. Действует сразу. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("owner");
  if (!can(s, "ai.settings")) throw new HttpError(403, "Правила ИИ меняет только владелец.");
  const b = await parseBody(req, Body);
  assertBiz(s, b.business);
  const r = await rememberReplyRule(b.business, b.rule, { ownerDirect: true, userId: s.userId });
  if (!r) throw new HttpError(422, "Слишком коротко: напишите правило полностью.");
  return json({ ok: true, lesson: r });
});
