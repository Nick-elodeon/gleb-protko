import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { setDestinationMode } from "@/lib/conversions/state";

type Ctx = { params: Promise<{ id: string }> };

/** M6-4 / M6-5: off → test → live (live after 14 days of test). Owner with 2FA step-up. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const { id } = await params;
  const b = await parseBody(req, z.object({ mode: z.enum(["off", "test", "live"]), code: z.string().max(20).nullable().optional() }));
  await requireStepUp(s, { code: b.code, require2fa: true });
  return json({ destination: await setDestinationMode({ ...s, stepUpUntil: Date.now() + 60_000 }, z.string().uuid().parse(id), b.mode) });
});
