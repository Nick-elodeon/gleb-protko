import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { bookingAction, BookingError } from "@/lib/crm/bookings";
import { parseRigaLocal } from "@/lib/time";
import { assertBookings } from "@/lib/auth/biz-guard";
import { healthOverrideOf } from "@/lib/health/guard";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("attend"), confirmHealth: z.boolean().optional(), amountCents: z.number().int().min(0).max(100_000_000).optional(), method: z.enum(["cash", "card", "transfer", "other"]).optional() }),
  z.object({ action: z.literal("no_show") }),
  z.object({ action: z.literal("cancel"), reason: z.string().max(300).optional() }),
  z.object({ action: z.literal("reschedule"), startsAt: z.string().min(10).max(40), acknowledge: z.array(z.string().max(30)).max(10).default([]) }),
  z.object({ action: z.literal("restore") }),
]);

export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("editor");
  assertBookings(s);
  const { id } = await params;
  if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(404, "Запись не найдена");
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new HttpError(400, "Пустой или повреждённый запрос"); }
  const b = Body.parse(raw);
  const actor = { id: s.userId, name: s.name };
  try {
    if (b.action === "attend") return json(await bookingAction(id, { action: "attend", payment: b.amountCents ? { amountCents: b.amountCents, method: b.method } : undefined, healthOverride: healthOverrideOf(s, b.confirmHealth) }, actor).then(slim));
    if (b.action === "reschedule") {
      let startsAt: Date;
      try { startsAt = parseRigaLocal(b.startsAt); } catch { throw new HttpError(400, "Неверная дата: укажите дату и время, например 20.11.2026 14:00"); }
      return json(await bookingAction(id, { action: "reschedule", startsAt, acknowledge: b.acknowledge }, actor).then(slim));
    }
    return json(await bookingAction(id, b.action === "cancel" ? { action: "cancel", reason: b.reason } : { action: b.action }, actor).then(slim));
  } catch (e) {
    if (e instanceof BookingError) throw new HttpError(e.status, e.message);
    throw e;
  }
});

const slim = (r: Awaited<ReturnType<typeof bookingAction>>) => ({ id: r.booking.id, status: r.booking.status, warnings: r.warnings, notes: r.notes });
