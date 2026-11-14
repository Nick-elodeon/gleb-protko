import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { segmentContacts } from "@/lib/crm/service";

const Segment = z.object({
  tags: z.array(z.string()).optional(), inactiveDays: z.number().int().min(1).max(3650).optional(), minVisits: z.number().int().min(0).optional(),
  hasOrderKind: z.enum(["cleaning", "sewing"]).optional(), language: z.enum(["lv", "ru", "en"]).optional(),
});
const Body = z.object({
  business: z.enum(["polar", "homestory"]), name: z.string().min(1).max(120), channel: z.enum(["whatsapp", "email", "telegram", "sms"]),
  segment: Segment, text: z.string().min(1).max(1500), scheduledAt: z.string().datetime({ offset: true }).nullish(), preview: z.boolean().optional(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  if (b.scheduledAt && s.role !== "owner") throw new HttpError(403, "Планировать отправку может только владелец");
  const audience = await segmentContacts(b.business, b.segment, b.channel);
  if (b.preview) return json({ recipients: audience.length, sample: audience.slice(0, 5).map((c) => c.name) });
  const [c] = await db().insert(schema.campaigns).values({
    business: b.business, name: b.name, channel: b.channel, segment: b.segment, text: b.text,
    status: b.scheduledAt ? "scheduled" : "draft", scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null,
    stats: { recipients: audience.length, delivered: 0, replied: 0, booked: 0 },
  }).returning();
  return json({ campaign: c });
});
