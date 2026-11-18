import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { markCollectionPeopleOk, unmarkCollectionPeopleOk } from "@/lib/pool/consent";

/** One tap «люди согласны» for a whole shoot (organic only) and its removal. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await ctx.params;
  const { ok } = z.object({ ok: z.boolean() }).parse(await req.json());
  const [c] = await db().select().from(schema.materialCollections).where(eq(schema.materialCollections.id, id));
  if (!c || (c.business && !s.businesses.includes(c.business))) throw new HttpError(404, "Съёмка не найдена");
  if (!can(s, "pool.write", { type: "material", business: c.business })) throw new HttpError(403, "Нет права отмечать съёмки");
  const actor = { kind: "user" as const, id: s.userId };
  return json(ok ? await markCollectionPeopleOk(id, actor) : await unmarkCollectionPeopleOk(id, actor));
});
