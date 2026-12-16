import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { updateAccount } from "@/lib/channels/admin";
import { channelsOwner } from "../_owner";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ defaultService: z.string().max(40).nullable().optional(), inBitrix: z.boolean().optional(), off: z.boolean().optional(), humanAgent: z.boolean().optional() });

/** Default service, «Пока в Битриксе», off / on, Messenger HUMAN_AGENT. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await channelsOwner();
  const id = uuidParam((await params).id, "Канал");
  const b = await parseBody(req, Body);
  return json({ account: await updateAccount(id, b) });
});
