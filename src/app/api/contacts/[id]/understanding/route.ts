import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { userActor } from "@/lib/mutate";
import { extractProfile, decideSuggestion } from "@/lib/messaging/profile";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("extract") }),
  z.object({ action: z.enum(["accept", "dismiss"]), id: z.string().uuid() }),
]);
type Ctx = { params: Promise<{ id: string }> };

/** «Понимание клиента» (package 5A): ask for proposals, accept («Верно») or dismiss («Нет») a chip. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Клиент");
  const b = await parseBody(req, Body);
  const [c] = await db().select({ businesses: schema.contacts.businesses }).from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!c) throw new NotFound("Клиент не найден");
  const biz = c.businesses.find((x) => s.businesses.includes(x)) ?? c.businesses[0] ?? null;
  assertCan(s, "entity.write", { type: "contact", business: biz });
  if (b.action === "extract") return json({ result: await extractProfile(id, userActor(s.userId)) });
  await decideSuggestion(id, b.id, b.action, s.userId);
  return json({ ok: true });
});
