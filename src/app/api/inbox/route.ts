import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { once } from "@/lib/crm/claims";
import { MANUAL_CHANNELS, recordInteraction } from "@/lib/crm/manual";
import { parseRigaLocal } from "@/lib/time";
import { assertContactBiz } from "@/lib/auth/biz-guard";

const Contact = z.object({
  name: z.string().trim().min(1).max(120), phone: z.string().max(30).optional(), email: z.string().email().max(120).optional().or(z.literal("")),
  igUsername: z.string().max(60).optional(), language: z.enum(["lv", "ru", "en"]).optional(),
  source: z.enum(MANUAL_CHANNELS).nullish(), allowDuplicate: z.boolean().optional(),
});
const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  contactId: z.string().uuid().optional(),
  newContact: Contact.optional(),
  channel: z.enum(MANUAL_CHANNELS),
  direction: z.enum(["in", "out", "note"]),
  text: z.string().trim().min(1).max(4000),
  /** ISO with offset, or a Riga wall-clock "2026-11-20T14:00". */
  at: z.string().max(40).nullish(),
  needsReply: z.boolean().optional(),
  task: z.object({ title: z.string().trim().min(1).max(300), dueAt: z.string().max(40).nullish() }).nullish(),
  clientKey: z.string().max(80).optional(),
});

/** Manual record of an interaction: «клиент написал / позвонил» or «я написал / позвонил». */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = await parseBody(req, Body);
  await assertContactBiz(s, b.contactId, b.business);
  const r = await once(b.clientKey ? `inbox:${b.clientKey}` : null, async () => {
    const res = await recordInteraction({
      business: b.business, contactId: b.contactId,
      newContact: b.newContact ? { ...b.newContact, email: b.newContact.email || undefined, igUsername: b.newContact.igUsername?.replace(/^@/, ""), source: b.newContact.source ?? b.channel } : undefined,
      channel: b.channel, direction: b.direction, text: b.text, at: b.at ? parseRigaLocal(b.at) : undefined, needsReply: b.needsReply,
      task: b.task ? { title: b.task.title, dueAt: b.task.dueAt ? parseRigaLocal(b.task.dueAt) : null } : null,
      actor: s.name, authorId: s.userId, clientKey: b.clientKey,
    });
    return { contactId: res.contact.id, conversationId: res.conversation.id, taskId: res.task?.id ?? null, duplicate: res.duplicate };
  });
  return json(r);
});
