import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { assertBiz, assertRowBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(1500),
  language: z.enum(["lv", "ru", "en"]).default("ru"), shortcut: z.string().trim().max(20).nullish(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = await parseBody(req, Body);
  assertBiz(s, b.business);
  const [t] = await db().insert(schema.replyTemplates).values({ ...b, shortcut: b.shortcut || null }).returning();
  return json({ template: t });
});

export const PATCH = route(async (req: Request) => {
  const s = await requireSession("editor");
  const { id, ...b } = await parseBody(req, Body.partial().extend({ id: z.string().uuid() }));
  assertBiz(s, b.business);
  await assertRowBiz(s, schema.replyTemplates, id);
  const [t] = await db().update(schema.replyTemplates).set({ ...b, ...(b.shortcut !== undefined ? { shortcut: b.shortcut || null } : {}) }).where(eq(schema.replyTemplates.id, id)).returning();
  if (!t) throw new NotFound("Шаблон не найден: возможно, его уже удалили.");
  return json({ template: t });
});

export const DELETE = route(async (req: Request) => {
  const s = await requireSession("editor");
  const id = uuidParam(new URL(req.url).searchParams.get("id"), "Шаблон");
  await assertRowBiz(s, schema.replyTemplates, id);
  await db().delete(schema.replyTemplates).where(eq(schema.replyTemplates.id, id));
  return json({ ok: true });
});
