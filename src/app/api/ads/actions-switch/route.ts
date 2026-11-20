import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json } from "@/lib/http";
import { setAdsActionsEnabled } from "@/lib/ads/actions/caps";

const Body = z.object({ on: z.boolean(), google: z.boolean().optional(), code: z.string().max(32).optional() });

/** S5: включить/выключить действия в кабинетах. Включить можно только при заданных потолках (в день и на месяц); выключить — всегда. Только владелец. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (s.role !== "owner") throw new HttpError(403, "Только владелец.");
  const b = Body.parse(await req.json());
  if (b.on) await requireStepUp(s, { code: b.code });
  return json({ ok: true, ...(await setAdsActionsEnabled(s, b.on, { google: b.google })) });
});
