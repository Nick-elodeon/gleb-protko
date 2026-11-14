import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";

const Body = z.object({ business: z.enum(["polar", "homestory"]), title: z.string().min(1).max(80), text: z.string().min(1).max(1500) });
export const POST = route(async (req: Request) => {
  await requireSession("editor");
  const [t] = await db().insert(schema.replyTemplates).values(Body.parse(await req.json())).returning();
  return json({ template: t });
});
export const DELETE = route(async (req: Request) => {
  await requireSession("editor");
  const id = z.string().uuid().parse(new URL(req.url).searchParams.get("id"));
  await db().delete(schema.replyTemplates).where(eq(schema.replyTemplates.id, id));
  return json({ ok: true });
});
