import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { ignoreLine } from "@/lib/bank/service";
import { financeSession } from "../../../../_lib";

const Body = z.object({ reason: z.string().max(200).default("") });

/** «Не относится к бизнесу». */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Строка выписки");
  const s = await financeSession(true, null, "money.bank");
  const b = await parseBody(req, Body);
  await ignoreLine(s, id, b.reason);
  return json({ ok: true });
});
