import { requireSession, HttpError } from "@/lib/auth";
import { StepUpRequired } from "@/lib/auth/totp";
import { assertDataManager } from "@/lib/data/wizard";
import { buildClientExport } from "@/lib/data/export";
import { updateDataRequest } from "@/lib/data/requests";
import { route, uuidParam , panelUrl } from "@/lib/http";
import { emit, userActor, withTx } from "@/lib/mutate";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";

type Ctx = { params: Promise<{ contactId: string }> };

/**
 * GET /api/data/export/:contactId[?withoutHealth=1][&request=<id>] — the client's ZIP (owner, `data.manage`).
 * Health questionnaires are decrypted only with the right and a fresh step-up: without it the answer is a redirect to the code page
 * (the code is asked, then the download starts again). The download is never cached.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("owner");
  assertDataManager(s);
  const contactId = uuidParam((await params).contactId, "Клиент");
  const url = new URL(req.url);
  const withoutHealth = url.searchParams.get("withoutHealth") === "1";
  const requestId = url.searchParams.get("request");
  let built;
  try {
    built = await buildClientExport(s, contactId, { withoutHealth });
  } catch (e) {
    if (e instanceof StepUpRequired) return Response.redirect(panelUrl(`/settings/step-up?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`, req), 303);
    throw e;
  }
  if (requestId) {
    const id = uuidParam(requestId, "Запрос");
    const [r] = await db().select().from(schema.dataRequests).where(eq(schema.dataRequests.id, id));
    if (!r || (r.contactId && r.contactId !== contactId)) throw new HttpError(404, "Запрос не найден или относится к другому клиенту.");
    await withTx(async (tx) => {
      await updateDataRequest(tx, id, { status: r.status === "received" ? "in_progress" : undefined }, userActor(s.userId));
      await tx.update(schema.dataRequests).set({ contactId, result: { exported: built.manifest.tables.map((t) => [t.name, t.rows]), at: built.manifest.generatedAt } }).where(eq(schema.dataRequests.id, id));
    });
  }
  await withTx((tx) => emit(tx, "data.exported", {
    data: { requestId: requestId ?? null, tables: built.manifest.tables.length, files: built.manifest.attachments.included, health: built.manifest.health.included },
    entity: { type: "contact", id: contactId }, actor: userActor(s.userId),
  }));
  return new Response(new Uint8Array(built.zip), {
    headers: {
      "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${built.filename}"`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    },
  });
});
