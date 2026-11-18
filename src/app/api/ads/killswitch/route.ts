import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json } from "@/lib/http";
import { getKillSwitch, releaseKillSwitch, setKillSwitch } from "@/lib/ads/actions/killswitch";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set"), scope: z.enum(["polar", "homestory", "_unassigned"]), reason: z.string().max(300) }),
  z.object({ action: z.literal("release"), scope: z.enum(["polar", "homestory", "_unassigned"]), code: z.string().max(32).optional() }),
]);

/** POST set: two taps, no code (safe direction), reason required. POST release: owner + step-up with 2FA. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = Body.parse(await req.json());
  if (b.action === "set") return json({ ok: true, ...(await setKillSwitch(s, b.scope, b.reason)) });
  if (s.role !== "owner") throw new HttpError(403, "Снять стоп может только владелец.");
  await requireStepUp(s, { code: b.code, require2fa: true });
  await releaseKillSwitch({ ...s, stepUpUntil: Date.now() + 60_000 }, b.scope);
  return json({ ok: true });
});

export const GET = route(async () => {
  const s = await requireSession("viewer");
  const ks = await getKillSwitch();
  return json({ items: s.businesses.map((b) => ({ business: b, on: ks[b]?.on === true, reason: ks[b]?.reason ?? "" })) });
});
