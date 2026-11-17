import { route, json, uuidParam } from "@/lib/http";
import { deleteProfile } from "@/lib/bank/service";
import { financeSession } from "../../../_lib";

export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Профиль");
  const s = await financeSession(true, null, "money.bank");
  await deleteProfile(id, s);
  return json({ ok: true });
});
