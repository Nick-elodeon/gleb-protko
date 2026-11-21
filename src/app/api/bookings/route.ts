import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createManualBooking, BookingError } from "@/lib/crm/bookings";
import { parseRigaLocal } from "@/lib/time";
import { HttpError } from "@/lib/auth";
import { assertBookings } from "@/lib/auth/biz-guard";
import { assertContactBiz, assertPassId } from "@/lib/auth/biz-guard";

const Body = z.object({
  clientId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  newContact: z.object({ name: z.string().max(120).default(""), phone: z.string().max(40).optional() }).optional(),
  serviceKey: z.string().min(1).max(60),
  resourceKey: z.string().max(60).optional(),
  /** Riga wall time "2026-11-20T14:00" or an ISO instant */
  startsAt: z.string().min(10).max(40),
  guests: z.number().int().min(1).max(30).default(1),
  payMode: z.enum(["onsite", "paid", "pass"]),
  passId: z.string().uuid().nullish(),
  amountCents: z.number().int().min(0).max(100_000_000).optional(),
  method: z.enum(["cash", "card", "transfer", "other"]).optional(),
  note: z.string().max(1000).optional(),
  acknowledge: z.array(z.string().max(30)).max(10).default([]),
  dryRun: z.boolean().optional(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  assertBookings(s);
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new HttpError(400, "Пустой или повреждённый запрос"); }
  const b = Body.parse(raw);
  await assertContactBiz(s, b.contactId);
  if (b.passId) await assertPassId(s, b.passId);
  let startsAt: Date;
  try { startsAt = parseRigaLocal(b.startsAt); } catch { throw new HttpError(400, "Неверная дата начала: укажите дату и время, например 20.11.2026 14:00"); }
  try {
    const r = await createManualBooking({ ...b, startsAt, passId: b.passId ?? null, actor: { id: s.userId, name: s.name } });
    return json({ id: r.booking?.id ?? null, warnings: r.warnings, duplicate: r.duplicate });
  } catch (e) {
    if (e instanceof BookingError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
