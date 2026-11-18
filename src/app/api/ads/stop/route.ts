import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json } from "@/lib/http";
import { emergencyStop, ownerResume, requestRelease, resumeCandidates, stopSummary } from "@/lib/ads/killswitch";

const scope = z.enum(["polar", "homestory", "_unassigned"]);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("stop"), scopes: z.array(scope).min(1).max(3), reason: z.string().max(300), pauseAll: z.boolean().optional() }),
  z.object({ action: z.literal("resume"), scope, objectIds: z.array(z.string().uuid()).max(500), code: z.string().max(32).optional() }),
  z.object({ action: z.literal("request_release"), scope, objectIds: z.array(z.string().uuid()).max(500) }),
]);

/**
 * M4-8: STOP — two taps, NO code (safe direction), a reason; by default only the block of mutations, «пауза всех» is a tick.
 * RESUME — the owner with a fresh step-up (2FA), only campaigns that worked before the stop. A manager asks via «Решения».
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = Body.parse(await req.json());
  if (b.action === "stop") return json({ ok: true, ...(await emergencyStop(s, { scopes: b.scopes, reason: b.reason, pauseAll: b.pauseAll })) });
  if (b.action === "request_release") return json({ ok: true, approvalId: await requestRelease(s, b.scope, b.objectIds) });
  if (s.role !== "owner") throw new HttpError(403, "Снять стоп может только владелец. Попросите через «Решения».");
  await requireStepUp(s, { code: b.code, require2fa: true });
  return json({ ok: true, ...(await ownerResume({ ...s, stepUpUntil: Date.now() + 60_000 }, b.scope, b.objectIds)) });
});

export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const sc = new URL(req.url).searchParams.get("resume");
  if (sc) {
    const p = scope.parse(sc);
    if (p === "_unassigned" ? s.role !== "owner" : !s.businesses.includes(p)) throw new HttpError(403, "Нет доступа.");
    return json(await resumeCandidates(p));
  }
  return json({ items: await stopSummary(s) });
});
