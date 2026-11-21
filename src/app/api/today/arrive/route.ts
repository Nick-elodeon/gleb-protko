import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { arrive } from "@/lib/today/arrive";
import { assertFrontDesk, asHttp } from "@/lib/today/guard";
import { healthOverrideOf } from "@/lib/health/guard";
import { assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  bookingId: z.string().min(1).max(80),
  amountCents: z.number().int().min(0).max(100_000_000).optional(),
  method: z.enum(["cash", "card", "transfer", "other"]).optional(),
  /** The red questionnaire was confirmed in the dialog (owner / manager / Polar administrator only). */
  confirmHealth: z.boolean().optional(),
});

/** «Пришёл» в один тап: визит + оплата/абонемент одной транзакцией. `needs_payment` — открыть лист оплаты. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  assertFrontDesk(s);
  // Визиты Polar: администратор Polar (и мастер-админ), менеджер Polar, владелец; HomeStory — нет.
  assertBiz(s, "polar");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  return json(await asHttp(() => arrive(b.bookingId, { id: s.userId, name: s.name }, { amountCents: b.amountCents, method: b.method, healthOverride: healthOverrideOf(s, b.confirmHealth) })));
});
