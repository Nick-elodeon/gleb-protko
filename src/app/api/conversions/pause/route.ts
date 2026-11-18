import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { setConversionsPaused } from "@/lib/conversions/state";

/** «Пауза всех исходящих конверсий»: set — owner or manager with a reason (safe direction); lift — owner with 2FA step-up. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({ paused: z.boolean(), reason: z.string().max(300).default(""), code: z.string().max(20).nullable().optional() }));
  if (!b.paused) await requireStepUp(s, { code: b.code, require2fa: true });
  await setConversionsPaused(b.paused ? s : { ...s, stepUpUntil: Date.now() + 60_000 }, b.paused, b.reason);
  return json({ ok: true, paused: b.paused });
});
