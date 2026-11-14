import { requireSession, HttpError } from "@/lib/auth";
import { route } from "@/lib/http";
import { debts, debtsCsv, monthBounds, paymentsCsv, paymentsInPeriod } from "@/lib/finance";

/** CSV для Excel (BOM, «;», запятая в суммах). Только владелец: в файле имена клиентов и суммы. */
export const GET = route(async (req: Request) => {
  await requireSession("owner");
  const u = new URL(req.url);
  const kind = u.searchParams.get("kind") ?? "payments";
  let body: string, name: string;
  if (kind === "debts") { body = debtsCsv(await debts()); name = "dolgi"; }
  else if (kind === "payments") {
    const { month, from, to } = monthBounds(u.searchParams.get("month"));
    const biz = u.searchParams.get("business");
    body = paymentsCsv(await paymentsInPeriod({ from, to, includeVoided: true, business: biz === "polar" || biz === "homestory" ? biz : undefined }));
    name = `platezhi-${month}`;
  } else throw new HttpError(400, "Неизвестный вид выгрузки");
  return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"`, "Cache-Control": "no-store" } });
});
