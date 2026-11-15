import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { route, json, uuidParam } from "@/lib/http";
import { canOnEntity, loadEntity } from "@/lib/entities";
import { userActor } from "@/lib/mutate";
import { revokeCardLink } from "@/lib/orders-public/links";

/** Отозвать ссылку клиента: клиент по ней увидит то же «ссылка больше не действует», что и для просроченной. */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Ссылка");
  const [l] = await db().select().from(schema.clientLinks).where(eq(schema.clientLinks.id, id));
  if (!l) throw new HttpError(404, "Ссылка не найдена.");
  const row = await loadEntity(l.refType, l.refId);
  if (!row || !canOnEntity(s, "entity.write", l.refType, row)) throw new HttpError(404, "Ссылка не найдена или нет доступа.");
  await revokeCardLink(id, userActor(s.userId));
  return json({ ok: true });
});
