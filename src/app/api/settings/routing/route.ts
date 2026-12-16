import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { assertBiz } from "@/lib/auth/biz-guard";
import { routingSettings, saveRoutingSettings } from "@/lib/crm/routing";
import { DAY_KEYS } from "@/lib/crm/working-hours";
import { replyReadiness } from "@/lib/messaging/reply-learn";
import { UserError } from "@/lib/crm/errors";
import { t } from "@/i18n";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/);
const Day = z.object({ from: HHMM, to: HHMM }).refine((d) => d.from < d.to, { message: "Время «с» должно быть раньше «до»" }).nullable();
const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  hours: z.object(Object.fromEntries(DAY_KEYS.map((d) => [d, Day.optional()])) as Record<(typeof DAY_KEYS)[number], z.ZodOptional<typeof Day>>).optional(),
  reminderMin: z.number().int().min(1).max(24 * 60).optional(),
  escalationMin: z.number().int().min(1).max(24 * 60).optional(),
  autoReplyOn: z.boolean().optional(),
  autoReply: z.object({ ru: z.string().trim().max(600), lv: z.string().trim().max(600) }).optional(),
  autoLead: z.boolean().optional(),
  skipOffShift: z.boolean().optional(),
  autoAccept: z.boolean().optional(),
  /** 0060: ИИ-ответ на первое сообщение. «Отправлять сам» раньше готовности — только с `force` (владелец подтвердил). */
  aiReplyMode: z.enum(["off", "approval", "auto"]).optional(),
  force: z.boolean().optional(),
});

export const GET = route(async (req: Request) => {
  const s = await requireSession("owner");
  const b = new URL(req.url).searchParams.get("business") === "polar" ? "polar" : "homestory";
  assertBiz(s, b);
  return json({ settings: await routingSettings(b) });
});

/** «Настройки → Распределение»: часы, минуты первого ответа, автоответ, переключатели. Только владелец. */
export const PUT = route(async (req: Request) => {
  const s = await requireSession("owner");
  const { business, force, ...patch } = await parseBody(req, Body);
  assertBiz(s, business);
  if (patch.aiReplyMode === "auto" && (await routingSettings(business)).aiReplyMode !== "auto") {
    const r = await replyReadiness(business);
    if (!r.ready && !force) throw new UserError(t("aireply.settings.notReadyError", { total: r.total, min: r.min, pct: Math.round(r.okShare * 100) }), 409, { notReady: true });
    (patch as { aiReplyForcedAt?: Date | null }).aiReplyForcedAt = r.ready ? null : new Date();
  }
  return json({ settings: await saveRoutingSettings(business, patch, s.userId) });
});
