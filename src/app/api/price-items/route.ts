import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { centsToDecimal } from "@/lib/money";
import { moneyCents } from "@/lib/homestory-schemas";

import { ItemBody } from "@/lib/price-item-schema";
import { assertBiz } from "@/lib/auth/biz-guard";

/** Каталог HomeStory (автодополнение в КП). Позиции не удаляются: только архив (active=false). */
export const GET = route(async (req: Request) => {
  await requireSession("viewer");
  const all = new URL(req.url).searchParams.get("all") === "1";
  const rows = await db().select().from(schema.priceItems).where(eq(schema.priceItems.business, "homestory")).orderBy(asc(schema.priceItems.group), asc(schema.priceItems.sort), asc(schema.priceItems.name));
  return json({ items: all ? rows : rows.filter((r) => r.active) });
});

export const POST = route(async (req: Request) => {
  assertBiz(await requireSession("editor"), "homestory");
  const b = ItemBody.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  const [item] = await db().insert(schema.priceItems).values({ business: "homestory", group: b.group, name: b.name, unit: b.unit, price: centsToDecimal(b.price), active: b.active, sort: b.sort }).returning();
  return json({ item }, 201);
});
