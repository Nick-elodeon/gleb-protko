import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { resolveQuick } from "./resolve";

const Body = z.object({ text: z.string().max(500), skip: z.array(z.enum(["assignee", "due", "priority", "business", "ref"])).optional() });

/** POST /api/quickadd/parse — chips of the quick add before Enter (shared by the web and the bot). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const b = await parseBody(req, Body);
  return json(await resolveQuick(b.text, s, { skip: b.skip }));
});
