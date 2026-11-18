import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { confirmTracking } from "@/lib/marketing/cards/store";

/** M1-5 (P1-7): «Трекинг подтверждён» on a campaign (owner): the CRM-based rules start to speak for it. */
export const PUT = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = z.object({ business: z.enum(["polar", "homestory"]), platform: z.string().max(20).default("meta"), campaignId: z.string().min(1).max(120), confirmed: z.boolean(), note: z.string().max(300).optional() }).parse(await req.json());
  await confirmTracking(s, b.business, b.platform, b.campaignId, b.confirmed, b.note ?? "");
  return json({ ok: true });
});
