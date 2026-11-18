import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { recordCall } from "@/lib/tracking/calls";

/** M6-3: a call with a mandatory «Откуда узнали?»; the caller's number is kept hashed in `call_events`. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({
    business: z.enum(["polar", "homestory"]), startedAt: z.string().max(40), durationSec: z.number().int().min(0).max(36_000).nullable().optional(),
    callerPhone: z.string().max(40).nullable().optional(), contactId: z.string().uuid().nullable().optional(), numberLabel: z.string().max(40).nullable().optional(),
    sourceManual: z.string().max(40), name: z.string().max(120).nullable().optional(),
  }));
  return json(await recordCall(s, { ...b, startedAt: new Date(b.startedAt) }));
});
