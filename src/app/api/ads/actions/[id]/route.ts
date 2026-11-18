import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { rereadAction, resolveUnknown } from "@/lib/ads/actions/reconciler";

const Body = z.discriminatedUnion("action", [z.object({ action: z.literal("reread") }), z.object({ action: z.literal("resolve"), applied: z.boolean() })]);

/** POST: «Перечитать» an action with an unknown result, or (owner) «Проверил в кабинете: применилось / нет». Never re-sends. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const id = uuidParam((await params).id, "Действие");
  const b = Body.parse(await req.json());
  if (b.action === "reread") return json({ ok: true, ...(await rereadAction(s, id)) });
  await resolveUnknown(s, id, b.applied);
  return json({ ok: true });
});
