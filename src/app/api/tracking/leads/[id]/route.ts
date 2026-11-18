import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { markLead } from "@/lib/tracking/resolve";
import { HOW_FOUND_CHIPS } from "@/lib/marketing/attribution-normalize";
import { mutate, userActor, withTx } from "@/lib/mutate";

type Ctx = { params: Promise<{ id: string }> };

/** «Разметить» (M6, G.6): «Откуда узнали?» or spam for a lead without a source. Business-scoped (`tracking.mark`), audited. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const id = z.string().uuid().parse((await params).id);
  const b = await parseBody(req, z.object({ selfReported: z.string().max(40).nullable().optional(), spam: z.boolean().optional() }));
  const [lead] = await db().select().from(schema.leadAttribution).where(eq(schema.leadAttribution.id, id));
  if (!lead) throw new HttpError(404, "Заявка не найдена.");
  assertCan(s, "tracking.mark", { business: lead.business }, "Размечать заявки может владелец или менеджер этого бизнеса.");
  if (b.selfReported && !HOW_FOUND_CHIPS[lead.business].some((c) => c.key === b.selfReported)) throw new HttpError(422, "Такого ответа нет в списке.");
  const row = await withTx(async (tx) => {
    const r = await markLead(tx, id, b);
    await mutate(tx, { entityType: "lead_attribution", entityId: id, actor: userActor(s.userId), changes: { self_reported: [lead.selfReportedSource, r.selfReportedSource], spam: [lead.spam, r.spam] } });
    return r;
  });
  return json({ lead: { id: row.id, method: row.method, platform: row.platform, selfReportedSource: row.selfReportedSource, spam: row.spam } });
});
