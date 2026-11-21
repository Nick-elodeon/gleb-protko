import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { writeEndingPasses } from "@/lib/today/batch";
import { assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({ passIds: z.array(z.string().uuid()).max(200).optional() });

/** «Написать всем» абонементам на грани: черновики продления на языке клиента в «К отправке». */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  if (!(s.role === "owner" || s.role === "manager" || s.job === "admin")) throw new HttpError(403, "Недостаточно прав.");
  assertBiz(s, "polar");
  const b = Body.parse(await req.json().catch(() => ({})));
  return json(await writeEndingPasses({ passIds: b.passIds }));
});
