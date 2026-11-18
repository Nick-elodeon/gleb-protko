import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, uuidParam } from "@/lib/http";
import { ignoreAlert, keepAutopause, labelAlert, pauseFromAlert, returnNow, whitelistFromAlert } from "@/lib/ads/protect/actions";
import { proposeIpExclusions } from "@/lib/ads/protect/ipx";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["pause4", "pause_morning", "ignore24", "whitelist", "keep", "ip"]) }),
  z.object({ action: z.literal("label"), label: z.enum(["true", "false", "unknown"]) }),
  z.object({ action: z.literal("return_now"), code: z.string().max(32).optional() }),
]);

/**
 * Buttons of the alert card (M4-7): pause 4 h / till the morning (a «Решение» asked by the system, decided by this person), ignore 24 h,
 * «это нормально», label, keep paused, prepare IP exclusions. «Вернуть сейчас» brings spend back: a fresh step-up with 2FA.
 * Rights and the business of the alert are checked in the library (owner / manager of that business; unassigned → owner).
 */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const id = uuidParam((await ctx.params).id, "Тревога");
  const b = Body.parse(await req.json());
  switch (b.action) {
    case "pause4": return json(await pauseFromAlert(s, id, "4h"));
    case "pause_morning": return json(await pauseFromAlert(s, id, "morning"));
    case "ignore24": await ignoreAlert(s, id, 24); return json({ ok: true, message: "Игнорируем 24 часа" });
    case "whitelist": await whitelistFromAlert(s, id); return json({ ok: true, message: "Отмечено как нормальное на 24 часа" });
    case "keep": return json({ ok: true, message: await keepAutopause(s, id) });
    case "ip": { const r = await proposeIpExclusions(s, id); return json({ ok: true, message: `Подготовлено решение: ${r.count} IP`, approvalId: r.approvalId }); }
    case "label": await labelAlert(s, id, b.label); return json({ ok: true });
    case "return_now": {
      await requireStepUp(s, { code: b.code, require2fa: true });
      return json({ ok: true, message: await returnNow({ ...s, stepUpUntil: Date.now() + 60_000 }, id) });
    }
  }
});
