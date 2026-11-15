import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { requireStepUp } from "@/lib/auth/totp";

const Body = z.object({ code: z.string().trim().min(6).max(20) });

/** Step-up: confirm a dangerous action with a code; valid 5 minutes for this browser. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const { code } = await parseBody(req, Body);
  await requireStepUp(s, { code });
  return json({ ok: true });
});
