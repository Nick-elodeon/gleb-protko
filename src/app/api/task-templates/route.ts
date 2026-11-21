import { z } from "zod";
import { asc } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { ensureStarterTemplates } from "@/lib/crm/tasks";
import { TemplateBody } from "./schema";
import { assertBiz } from "@/lib/auth/biz-guard";

/** GET /api/task-templates — all templates (the 6 starter ones are created on first use). */
export const GET = route(async () => {
  await requireSession("staff");
  await ensureStarterTemplates();
  const rows = await db().select().from(schema.taskTemplates).orderBy(asc(schema.taskTemplates.title));
  return json({ templates: rows });
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = await parseBody(req, TemplateBody);
  assertBiz(s, b.business);
  const [row] = await db().insert(schema.taskTemplates).values({ ...b, updatedBy: s.userId }).returning();
  return json({ template: row });
});
