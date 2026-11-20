import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { getAutonomyLimits, setAutonomyLimits, PRESETS } from "@/lib/ai/loop/autonomy";

export const GET = route(async () => { await requireSession("viewer"); return json({ limits: await getAutonomyLimits() }); });

const Patch = z.object({
  preset: z.enum(PRESETS as [string, ...string[]]).optional(),
  messages: z.object({ fromHour: z.number().int(), toHour: z.number().int(), perClientPerDay: z.number().int(), undoMinutes: z.number().int() }).partial().optional(),
  posts: z.object({ perDay: z.number().int(), slotsFromApprovedPlan: z.boolean() }).partial().optional(),
  ads: z.object({ stepPct: z.number().int(), minHoursBetween: z.number().int(), cumulativePct30d: z.number().int(), autoPauseLosing: z.boolean(), monthlyCapCents: z.number().int().nullable() }).partial().optional(),
  aiBudget: z.object({ monthlyCents: z.number().int(), warnPercent: z.number().int() }).partial().optional(),
  delegate: z.null().optional(),
}).strict();

/** «Без моего Да»: пресет и лимиты (владелец). Бюджет ИИ пишется и в `ai_config`, чтобы шлюз считал от того же числа. */
export const PATCH = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "ai.settings")) throw new HttpError(403, "Менять это может только владелец.");
  const b = Patch.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  const limits = await setAutonomyLimits(b as Parameters<typeof setAutonomyLimits>[0]);
  if (b.aiBudget?.monthlyCents !== undefined || b.aiBudget?.warnPercent !== undefined) {
    const { updateAiConfig } = await import("@/lib/ai/config");
    await updateAiConfig({ monthlyCents: limits.aiBudget.monthlyCents, alertPercent: limits.aiBudget.warnPercent }, { kind: "user", id: s.userId });
  }
  return json({ limits, message: "Сохранено" });
});
