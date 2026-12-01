import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { listMaterials, poolCounts, type PoolFilters } from "@/lib/pool/query";
import { monthRange } from "@/lib/ui/date-groups";

const Q = z.object({
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
  biz: z.string().max(20).optional(), business: z.enum(["polar", "homestory", "common"]).optional(),
  state: z.enum(["inbox", "ready", "hold", "archived", "trashed", "needs_decision"]).optional(),
  kind: z.enum(["photo", "video", "voice", "text"]).optional(), people: z.enum(["unknown", "none", "present"]).optional(),
  rights: z.enum(["own", "client_ugc_permission", "stock_licensed", "third_party", "unknown"]).optional(),
  tag: z.string().max(40).optional(), q: z.string().max(100).optional(), collection: z.string().uuid().optional(),
  unused: z.enum(["1", "0"]).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  orientation: z.enum(["vertical", "portrait", "square", "landscape"]).optional(), season: z.string().max(20).optional(), counts: z.enum(["1"]).optional(),
  sort: z.enum(["captured", "added"]).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

/** The pool list: cursor, filters, server-side scope (`marketingScope`: a business outside the user's scope is never returned). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (!can(s, "pool.read", { type: "material", business: null })) throw new HttpError(403, "Нет доступа к материалам");
  const sp = Q.parse(Object.fromEntries(new URL(req.url).searchParams));
  const sc = await marketingScope(s, sp.biz ?? null);
  const f: PoolFilters = {
    biz: sc.biz, business: sp.business ?? null, state: sp.state ?? null, kind: sp.kind ?? null, people: sp.people ?? null, rights: sp.rights ?? null,
    tag: sp.tag ?? null, q: sp.q ?? null, collectionId: sp.collection ?? null, unused: sp.unused === "1", from: sp.from ?? null, to: sp.to ?? null,
    orientation: sp.orientation ?? null, season: sp.season ?? null, sort: sp.sort ?? null,
  };
  const mr = sp.month ? monthRange(sp.month) : null;
  if (mr) { f.from = mr.from; f.to = mr.to; }
  const page = await listMaterials(s, f, { cursor: sp.cursor, limit: sp.limit });
  return json({ ...page, scope: { value: sc.scope, biz: sc.biz }, ...(sp.counts ? { counts: await poolCounts(s, sc.biz) } : {}) });
});
