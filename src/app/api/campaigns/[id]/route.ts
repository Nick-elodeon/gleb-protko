import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { gateCampaignSend } from "@/lib/approvals";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { enqueue, Q } from "@/lib/queue";
import { db, schema } from "@/lib/db";
import { channelConfigured } from "@/lib/crm/channels";
import { segmentContacts } from "@/lib/crm/service";
import { NotFound } from "@/lib/crm/errors";
import { SegmentSchema } from "@/lib/crm/schemas";
import { assertBiz } from "@/lib/auth/biz-guard";

type Ctx = { params: Promise<{ id: string }> };

async function load(id: string) {
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!c) throw new NotFound("Рассылка не найдена: возможно, её уже удалили.");
  return c;
}

/** Send a draft now (worker), or `{ action: "prepare" }` — prepare it for manual sending when no channel is connected. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const session = await requireSession("owner");
  const id = uuidParam((await params).id, "Рассылка");
  const raw = await req.text();
  const { action } = raw.trim() ? await parseBody(new Request(req.url, { method: "POST", body: raw }), z.object({ action: z.enum(["send", "prepare"]).default("send") })) : { action: "send" as const };
  const c = await load(id);
  if (action === "prepare") {
    if (!["draft", "scheduled", "prepared"].includes(c.status)) throw new HttpError(409, "Эту рассылку уже отправили, подготовить её вручную нельзя.");
    const audience = await segmentContacts(c.business, c.segment, c.channel);
    const [p] = await db().update(schema.campaigns).set({ status: "prepared", scheduledAt: null, stats: { ...c.stats, recipients: audience.length } }).where(eq(schema.campaigns.id, id)).returning();
    return json({ campaign: p });
  }
  if (!channelConfigured(c.business, c.channel)) {
    throw new HttpError(409, "Канал не подключён: автоматически отправить нельзя. Подготовьте рассылку вручную: получите список с готовыми ссылками WhatsApp.");
  }
  // 2B: a sender who cannot approve asks instead (the approved send runs the same update below).
  if (c.status === "draft") {
    const gate = await gateCampaignSend(session, id);
    if (gate) return json({ ok: true, pendingApproval: { id: gate.id, kind: gate.kind, message: "Рассылка отправлена на утверждение." } });
  }
  const [row] = await db().update(schema.campaigns).set({ status: "scheduled", scheduledAt: new Date() })
    .where(and(eq(schema.campaigns.id, id), eq(schema.campaigns.status, "draft"))).returning();
  if (!row) throw new HttpError(409, "Эта рассылка уже отправлена или отправляется");
  await enqueue(Q.sendCampaign, { campaignId: id }, { singletonKey: `campaign:${id}` });
  return json({ ok: true });
});

const Patch = z.object({
  name: z.string().trim().min(1).max(120).optional(), channel: z.enum(["whatsapp", "email", "telegram", "sms"]).optional(), segment: SegmentSchema.optional(),
  text: z.string().trim().min(1).max(1500).optional(), scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
});

/** Edit a draft / scheduled / prepared mailing. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Рассылка");
  const b = await parseBody(req, Patch);
  const c = await load(id);
  assertBiz(s, c.business);
  if (!["draft", "scheduled", "prepared"].includes(c.status)) throw new HttpError(409, "Отправленную рассылку изменить нельзя. Создайте новую.");
  if (b.scheduledAt && s.role !== "owner") throw new HttpError(403, "Планировать отправку может только владелец");
  const next = { ...c, ...b, segment: b.segment ?? c.segment, channel: b.channel ?? c.channel };
  const audience = await segmentContacts(c.business, next.segment, next.channel);
  const [u] = await db().update(schema.campaigns).set({
    ...(b.name ? { name: b.name } : {}), ...(b.channel ? { channel: b.channel } : {}), ...(b.segment ? { segment: b.segment } : {}), ...(b.text ? { text: b.text } : {}),
    ...(b.scheduledAt !== undefined ? { scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null, status: b.scheduledAt ? ("scheduled" as const) : c.status === "scheduled" ? ("draft" as const) : c.status } : {}),
    stats: { ...c.stats, recipients: audience.length },
  }).where(eq(schema.campaigns.id, id)).returning();
  return json({ campaign: u });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Рассылка");
  const c = await load(id);
  assertBiz(s, c.business);
  if (c.status === "sending" || c.status === "sent") throw new HttpError(409, "Отправленную рассылку удалить нельзя: она остаётся в истории.");
  await db().delete(schema.campaigns).where(and(eq(schema.campaigns.id, id), inArray(schema.campaigns.status, ["draft", "scheduled", "prepared", "failed"])));
  return json({ ok: true });
});
