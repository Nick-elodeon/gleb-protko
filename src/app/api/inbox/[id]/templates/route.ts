import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { approvedTemplates, sendTemplate } from "@/lib/channels/outbound";
import { UserError } from "@/lib/crm/errors";
import { inboxConversation } from "../_conv";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** Approved WhatsApp templates of the dialog's number (the 24-hour window is closed). `?refresh=1` asks the provider again. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { business, channel } = await inboxConversation((await params).id);
  if (channel !== "whatsapp") throw new UserError("Шаблоны — только для WhatsApp.", 422);
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  return json(await approvedTemplates(business, { refresh }));
});

const Body = z.object({ templateId: z.string().uuid(), params: z.array(z.string().max(1000)).max(20).default([]) });

/** Send a template with the variables the person filled. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { s, id } = await inboxConversation((await params).id);
  const b = await parseBody(req, Body);
  const r = await sendTemplate(id, b, { authorId: s.userId });
  return json({ message: r.message });
});
