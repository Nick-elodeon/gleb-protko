import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { createSite, listSites } from "@/lib/tracking/site";

/** M6-1: tracking sites (owner only). A new site is inactive: collection starts only when the owner switches it on. */
export const GET = route(async () => json({ sites: await listSites(await requireSession("viewer")) }));

export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({
    business: z.enum(["polar", "homestory"]), domain: z.string().trim().min(3).max(120), origins: z.array(z.string().max(200)).min(1).max(5),
    kind: z.enum(["site", "altegio", "panel_public"]).optional(), gtmContainerId: z.string().max(40).nullable().optional(), cmpVendor: z.string().max(60).nullable().optional(),
  }));
  return json({ site: await createSite(s, b) });
});
