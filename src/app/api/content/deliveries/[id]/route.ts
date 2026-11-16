import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { cancelDelivery, markManualPublished, reconcileCandidates, resolveUnknown, retryDelivery } from "@/lib/content/publish/deliveries";

type Ctx = { params: Promise<{ id: string }> };
const link = z.string().url().max(500).regex(/^https?:\/\//i);

async function load(id: string) {
  const [d] = await db().select().from(schema.publicationDeliveries).where(eq(schema.publicationDeliveries.id, uuidParam(id)));
  if (!d) throw new HttpError(404, "Публикация не найдена.");
  return d;
}

/** Reconciliation helper: what the account shows now (owner, `content.publish`). Tokens never leave the server. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const d = await load((await params).id);
  assertCan(s, "content.publish", { business: d.business }, "Сверять публикации может владелец.");
  return json({ items: await reconcileCandidates(d.id) });
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("mark_manual"), url: link.optional().or(z.literal("")) }),
  z.object({ action: z.literal("resolve"), outcome: z.enum(["published", "not_published"]), remoteId: z.string().max(100).optional(), url: link.optional().or(z.literal("")) }),
]);

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const d = await load((await params).id);
  const a = await parseBody(req, Action);
  const by = { userId: s.userId, name: s.name || "web" };
  try {
    switch (a.action) {
      case "retry": assertCan(s, "content.write", { business: d.business }); return json({ ok: true, status: (await retryDelivery(d.id, by)).status });
      case "cancel": assertCan(s, "content.write", { business: d.business }); return json({ ok: true, status: (await cancelDelivery(d.id, by)).status });
      case "mark_manual": assertCan(s, "content.write", { business: d.business }); return json({ ok: true, status: (await markManualPublished(d.id, { permalink: a.url || null }, by)).status });
      case "resolve": {
        // The one place where a person decides what happened to a publication with an unknown outcome: owner only.
        assertCan(s, "content.publish", { business: d.business }, "Итог публикации сверяет владелец.");
        const r = await resolveUnknown(d.id, a.outcome === "published" ? { kind: "published", remoteId: a.remoteId ?? null, permalink: a.url || null } : { kind: "not_published" }, by);
        return json({ ok: true, status: r.status });
      }
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, e instanceof Error ? e.message : "Не получилось.");
  }
});
