import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { cancelLaunch, pauseLaunch, requestCreate, requestLaunch, saveLaunch } from "@/lib/ads/launch/service";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), business: z.enum(["polar", "homestory"]), accountId: z.string().max(40), draftId: z.string().uuid().nullable().optional(), postId: z.string().uuid().nullable().optional(), spec: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal("request_create") }),
  z.object({ action: z.literal("request_launch") }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("cancel") }),
]);

/**
 * One launch: edit, send for a decision («создать на паузе» / «запустить»), pause, cancel. The business of the launch is checked in the service
 * (another business answers 404 / 403). Only «Пауза» reaches Meta from here; creating and switching on happen after «Да» in «Решения».
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const id = uuidParam((await params).id, "Запуск");
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "save": { const l = await saveLaunch(s, { business: b.business, accountId: b.accountId, draftId: b.draftId ?? null, postId: b.postId ?? null, spec: b.spec as never }, id); return json({ ok: true, launch: { id: l.id, status: l.status } }); }
    case "request_create": { const r = await requestCreate(s, id); return json({ ok: true, approvalId: r.approvalId, warnings: r.plan.warnings }); }
    case "request_launch": { const r = await requestLaunch(s, id); return json({ ok: true, approvalId: r.approvalId, warnings: r.plan.warnings }); }
    case "pause": { const l = await pauseLaunch(s, id); return json({ ok: true, status: l.status }); }
    case "cancel": await cancelLaunch(s, id); return json({ ok: true });
  }
});
