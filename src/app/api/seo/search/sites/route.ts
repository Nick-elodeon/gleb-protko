import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { connectSite, disconnectSite, discoverSites } from "@/lib/search/gsc-sync";
import { enqueue, Q } from "@/lib/queue";
import { needBiz, needOwner, searchSession } from "../_lib";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("discover"), business: z.enum(["polar", "homestory"]) }),
  z.object({ action: z.literal("connect"), business: z.enum(["polar", "homestory"]), property: z.string().trim().min(5).max(300) }),
  z.object({ action: z.literal("disconnect"), business: z.enum(["polar", "homestory"]), id: z.string().uuid() }),
]);

/** POST /api/seo/search/sites — the owner: see the Search Console sites the service account reads, connect one to ONE brand, or stop it. */
export const POST = route(async (req: Request) => {
  const s = await searchSession();
  needOwner(s);
  const b = await parseBody(req, Body);
  needBiz(s, b.business);
  if (b.action === "discover") return json(await discoverSites(b.business));
  if (b.action === "disconnect") return json({ ok: await disconnectSite(b.business, b.id) });
  const site = await connectSite(b.business, b.property, s.userId);
  await enqueue(Q.gscSync, { siteId: site.id }).catch(() => undefined);
  return json({ site: { id: site.id, property: site.property } }, 201);
});
