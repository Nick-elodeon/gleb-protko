import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { deleteManualSpend, manualSpendList, saveManualSpend } from "@/lib/marketing/manual-spend";
import { ymd } from "@/lib/time";
import { z } from "zod";

/** M1-8: manual weekly spend of a platform without an API (Google). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = z.enum(["polar", "homestory"]).parse(new URL(req.url).searchParams.get("business"));
  return json({ items: await manualSpendList(s, b) });
});
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  return json({ entry: await saveManualSpend(s, await req.json(), ymd(new Date())) });
});
export const DELETE = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await deleteManualSpend(s, z.string().uuid().parse(new URL(req.url).searchParams.get("id")));
  return json({ ok: true });
});
