import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { requireStepUp } from "@/lib/auth/totp";
import { connectWhatsApp } from "@/lib/channels/admin";
import { channelsOwner } from "../_owner";

export const dynamic = "force-dynamic";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  provider: z.enum(["meta", "360dialog"]),
  phoneId: z.string().trim().max(40).default(""),
  wabaId: z.string().trim().max(40).optional().nullable(),
  display: z.string().trim().max(40).optional().nullable(),
  key: z.string().min(1, "Вставьте ключ").max(2000),
  stepUpCode: z.string().max(20).optional(),
});

/** Connect a WhatsApp number: the owner pastes the provider key himself (stored encrypted, never shown again). */
export const POST = route(async (req: Request) => {
  const s = await channelsOwner();
  const { stepUpCode, ...b } = await parseBody(req, Body);
  // a key of a number is a secret: with 2FA on, a fresh confirmation by code (as for mail boxes and ad tokens)
  await requireStepUp(s, { code: stepUpCode });
  const r = await connectWhatsApp({ ...b, actor: userActor(s.userId) });
  return json({ accountId: r.account.id, status: r.account.status, test: r.test });
});
