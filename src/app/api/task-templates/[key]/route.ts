import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { TemplateBody } from "../schema";
import { assertBiz, assertTaskTemplateBiz } from "@/lib/auth/biz-guard";

type Ctx = { params: Promise<{ key: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const key = decodeURIComponent((await params).key);
  const { key: _k, ...b } = await parseBody(req, TemplateBody.partial());
  assertBiz(s, b.business);
  await assertTaskTemplateBiz(s, key);
  const [row] = await db().update(schema.taskTemplates).set({ ...b, updatedAt: new Date(), updatedBy: s.userId }).where(eq(schema.taskTemplates.key, key)).returning();
  if (!row) throw new NotFound("Шаблон не найден.");
  return json({ template: row });
});

/** Templates are switched off rather than deleted (existing tasks keep `template_key`). */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const key = decodeURIComponent((await params).key);
  await assertTaskTemplateBiz(s, key);
  const rows = await db().delete(schema.taskTemplates).where(eq(schema.taskTemplates.key, key)).returning();
  if (!rows.length) throw new NotFound("Шаблон не найден.");
  return json({ ok: true });
});
