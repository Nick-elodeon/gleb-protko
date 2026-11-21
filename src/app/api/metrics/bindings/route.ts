import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { can } from "@/lib/auth/can";
import { setBinding, getBinding, clearBinding, bindingsOf } from "@/lib/metrics/index";
import { assertEntityBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  entityType: z.enum(["post", "campaign", "deal"]),
  entityId: z.string().min(1).max(64),
  labItemId: z.string().uuid().nullable().optional(),
  variant: z.string().max(40).nullable().optional(),
  utm: z.object({ source: z.string().max(80).nullable().optional(), medium: z.string().max(80).nullable().optional(), campaign: z.string().max(80).nullable().optional(), content: z.string().max(80).nullable().optional() }).optional(),
});

/** Привязка поста / рассылки / сделки к эксперименту, варианту и UTM. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  if (!can(s, "entity.write", { type: b.entityType === "post" ? "post" : b.entityType })) throw new HttpError(403, "Нет прав на этот объект.");
  await assertEntityBiz(s, b.entityType, b.entityId);
  return json({ binding: await setBinding({ ...b, actorId: s.userId }) });
});

export const GET = route(async (req: NextRequest) => {
  await requireSession("viewer");
  const q = req.nextUrl.searchParams;
  const item = q.get("labItemId");
  if (item) return json({ bindings: await bindingsOf(item) });
  const type = q.get("entityType"), id = q.get("entityId");
  if ((type !== "post" && type !== "campaign" && type !== "deal") || !id) throw new HttpError(400, "Нужны labItemId или entityType и entityId.");
  return json({ binding: await getBinding(type, id) });
});

export const DELETE = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.pick({ entityType: true, entityId: true }).parse(await req.json());
  if (!can(s, "entity.write", { type: b.entityType })) throw new HttpError(403, "Нет прав на этот объект.");
  await assertEntityBiz(s, b.entityType, b.entityId);
  await clearBinding(b.entityType, b.entityId);
  return json({ ok: true });
});
