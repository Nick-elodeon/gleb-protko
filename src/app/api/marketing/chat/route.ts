import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { askChat } from "@/lib/marketing/chat";

/** M6-7: marketing chat — read-only tools of ONE business of the user; numbers only from the snapshot (validator). Rate limited. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({ business: z.enum(["polar", "homestory"]), question: z.string().trim().min(2).max(500), days: z.number().int().optional() }));
  return json(await askChat(s, b));
});
