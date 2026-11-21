import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { segmentContacts } from "@/lib/crm/service";
import { channelConfigured } from "@/lib/crm/channels";
import { once } from "@/lib/crm/claims";
import { SegmentSchema } from "@/lib/crm/schemas";
import { assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), name: z.string().trim().min(1, "Введите название рассылки").max(120), channel: z.enum(["whatsapp", "email", "telegram", "sms"]),
  segment: SegmentSchema, text: z.string().trim().min(1, "Введите текст сообщения").max(1500), scheduledAt: z.string().datetime({ offset: true }).nullish(),
  preview: z.boolean().optional(),
  /** Prepare for manual sending (no connected channel): status «Подготовлена вручную». */
  prepare: z.boolean().optional(),
  clientKey: z.string().max(80).optional(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const { clientKey, ...b } = await parseBody(req, Body);
  assertBiz(s, b.business);
  if (b.scheduledAt && s.role !== "owner") throw new HttpError(403, "Планировать отправку может только владелец");
  const audience = await segmentContacts(b.business, b.segment, b.channel);
  const ready = channelConfigured(b.business, b.channel);
  if (b.preview) return json({ recipients: audience.length, sample: audience.slice(0, 5).map((c) => c.name), channelReady: ready });
  if (b.scheduledAt && !ready) throw new HttpError(409, "Канал не подключён: запланировать автоматическую отправку нельзя. Подготовьте рассылку вручную.");
  const r = await once(clientKey ? `campaign:${clientKey}` : null, async () => {
    const [c] = await db().insert(schema.campaigns).values({
      business: b.business, name: b.name, channel: b.channel, segment: b.segment, text: b.text,
      status: b.prepare ? "prepared" : b.scheduledAt ? "scheduled" : "draft", scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null,
      stats: { recipients: audience.length, delivered: 0, replied: 0, booked: 0 },
    }).returning();
    return { campaign: c };
  });
  return json(r);
});
