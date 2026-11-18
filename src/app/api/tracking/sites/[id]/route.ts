import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { setSiteActive } from "@/lib/tracking/site";

type Ctx = { params: Promise<{ id: string }> };

/** M6-1: switch collection of a site on / off (owner, audited). */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const { id } = await params;
  const b = await parseBody(req, z.object({ active: z.boolean() }));
  return json({ site: await setSiteActive(s, z.string().uuid().parse(id), b.active) });
});
