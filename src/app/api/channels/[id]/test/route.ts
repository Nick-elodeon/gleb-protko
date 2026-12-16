import { route, json, uuidParam } from "@/lib/http";
import { testAccount } from "@/lib/channels/admin";
import { channelsOwner } from "../../_owner";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** «Тест»: read calls only (token, number, webhook subscription) — nothing is sent to anybody. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  await channelsOwner();
  const id = uuidParam((await params).id, "Канал");
  return json(await testAccount(id));
});
