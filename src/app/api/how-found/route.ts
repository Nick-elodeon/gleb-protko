import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { getHowFound, setHowFound } from "@/lib/marketing/how-found";

const Q = z.object({ entityType: z.enum(["booking", "order", "deal"]), entityId: z.string().min(1).max(64) });

/** M1-8: «Откуда узнали?» — read the answer and the chips of the record's business. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const u = new URL(req.url);
  const q = Q.parse({ entityType: u.searchParams.get("entityType"), entityId: u.searchParams.get("entityId") });
  return json(await getHowFound(s, q.entityType, q.entityId));
});

export const PUT = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Q.extend({ source: z.string().max(40).nullable() }));
  await setHowFound(s, b.entityType, b.entityId, b.source);
  return json(await getHowFound(s, b.entityType, b.entityId));
});
