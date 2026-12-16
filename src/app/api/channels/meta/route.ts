import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { useMetaAccount } from "@/lib/channels/admin";
import { channelsOwner } from "../_owner";

export const dynamic = "force-dynamic";

const Body = z.object({ connectionId: z.string().uuid(), channel: z.enum(["messenger", "instagram"]), business: z.enum(["polar", "homestory"]) });

/** Use a page (Messenger) or an Instagram account found by «Войти через Meta» for the inbox of a business. */
export const POST = route(async (req: Request) => {
  await channelsOwner();
  const b = await parseBody(req, Body);
  const r = await useMetaAccount(b);
  return json({ accountId: r.account.id, status: r.account.status, test: r.test });
});
