import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { runNotificationAction, type NotificationAction } from "@/lib/decisions/actions";

const ACTIONS: NotificationAction[] = ["read", "seen", "resolve", "reply", "done", "tomorrow", "accept", "return"];
const Body = z.object({ text: z.string().max(4000).optional() });
type Ctx = { params: Promise<{ id: string; action: string }> };

/** POST /api/notifications/:id/{read|seen|resolve|reply|done|tomorrow|accept|return} — действие над своим уведомлением. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const p = await params;
  const id = uuidParam(p.id, "Уведомление");
  if (!(ACTIONS as string[]).includes(p.action)) throw new HttpError(404, "Неизвестное действие.");
  const raw = await req.text();
  const b = raw.trim() ? Body.parse(JSON.parse(raw)) : {};
  const message = await runNotificationAction(s, id, p.action as NotificationAction, { text: b.text ?? null, via: "web" });
  return json({ ok: true, message });
});
