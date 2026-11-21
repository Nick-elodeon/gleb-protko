import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { centsToDecimal } from "@/lib/money";
import { ItemBody } from "@/lib/price-item-schema";
import { assertBiz } from "@/lib/auth/biz-guard";

export const PATCH = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  assertBiz(await requireSession("editor"), "homestory");
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, "Позиция не найдена");
  const b = ItemBody.partial().parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  const set = { ...(b.group !== undefined && { group: b.group }), ...(b.name !== undefined && { name: b.name }), ...(b.unit !== undefined && { unit: b.unit }),
    ...(b.price !== undefined && { price: centsToDecimal(b.price) }), ...(b.active !== undefined && { active: b.active }), ...(b.sort !== undefined && { sort: b.sort }) };
  if (!Object.keys(set).length) throw new HttpError(422, "Нечего менять");
  const [item] = await db().update(schema.priceItems).set(set).where(eq(schema.priceItems.id, id)).returning();
  if (!item) throw new HttpError(404, "Позиция не найдена");
  return json({ item });
});
