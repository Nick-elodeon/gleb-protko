import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";

const Body = z.object({ enabled: z.boolean().optional(), text: z.string().trim().min(1).max(1500).optional(), param: z.string().max(40).optional() });
type Ctx = { params: Promise<{ id: string }> };
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await requireSession("owner");
  const id = uuidParam((await params).id, "Автосообщение");
  const b = await parseBody(req, Body);
  if (!Object.keys(b).length) return json({ ok: true });
  const [a] = await db().update(schema.automations).set(b).where(eq(schema.automations.id, id)).returning();
  if (!a) throw new NotFound("Автосообщение не найдено.");
  return json({ automation: a });
});
