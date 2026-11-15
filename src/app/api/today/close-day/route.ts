import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { closeDay, closeDayPlan } from "@/lib/today/close-day";

const BIZ = z.enum(["polar", "homestory"]);
const Body = z.object({
  business: BIZ,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  visits: z.array(z.object({ id: z.string().min(1).max(80), action: z.enum(["attend", "no_show", "skip"]), amountCents: z.number().int().min(0).max(100_000_000).optional() })).max(200).optional(),
  cashCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  cashComment: z.string().max(500).optional(),
  tasks: z.array(z.object({ id: z.string().uuid(), action: z.enum(["tomorrow", "close", "keep"]), reason: z.string().max(300).optional() })).max(200).optional(),
  outbox: z.array(z.object({ id: z.string().uuid(), action: z.enum(["sent", "tomorrow", "keep"]) })).max(200).optional(),
  note: z.string().max(2000).optional(),
});

function checkBusiness(s: Awaited<ReturnType<typeof requireSession>>, biz: "polar" | "homestory") {
  if (!s.businesses.includes(biz)) throw new HttpError(403, "Это направление вам недоступно.");
  if (biz === "polar" && !(s.role === "owner" || s.role === "manager" || s.job === "admin")) throw new HttpError(403, "День Polar закрывает администратор, менеджер или владелец.");
}

/** План закрытия дня: предзаполнено всё, что можно решить за человека. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("staff");
  const url = new URL(req.url);
  const biz = BIZ.parse(url.searchParams.get("business"));
  checkBusiness(s, biz);
  return json(await closeDayPlan(s, biz));
});

/** Подтвердить и закрыть: одна транзакция. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  checkBusiness(s, b.business);
  return json(await closeDay(s, b));
});
