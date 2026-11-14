import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";

const Body = z.object({ enabled: z.boolean().optional(), text: z.string().min(1).max(1500).optional(), param: z.string().max(40).optional() });
type Ctx = { params: Promise<{ id: string }> };
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await requireSession("owner");
  const { id } = await params;
  const b = Body.parse(await req.json());
  const [a] = await db().update(schema.automations).set(b).where(eq(schema.automations.id, id)).returning();
  return json({ automation: a });
});
