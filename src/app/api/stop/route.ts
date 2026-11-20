import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { getStopState, releaseStop, stopAll, canStop } from "@/lib/stop";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("stop"), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal("release"), code: z.string().max(32).optional() }),
]);

/** GET: состояние «Стоп всё» для шапки. */
export const GET = route(async () => {
  await requireSession("viewer");
  return json({ ok: true, state: await getStopState() });
});

/** POST stop: владелец и менеджер, без кода (безопасное направление). POST release: только владелец, с 2FA и свежим кодом. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  if (b.action === "stop") {
    if (!canStop(s)) throw new HttpError(403, "Поставить стоп может владелец или менеджер.");
    return json({ ok: true, state: await stopAll(s, b.reason || "Стоп всё", "panel") });
  }
  if (s.role !== "owner") throw new HttpError(403, "Снять стоп может только владелец.");
  await requireStepUp(s, { code: b.code, require2fa: true });
  return json({ ok: true, state: await releaseStop(s) });
});
