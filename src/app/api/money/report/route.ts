import { route } from "@/lib/http";
import { HttpError, requireSession } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { loadComparison, type Mode } from "@/lib/reports/pnl";
import { auditReportDownload, parseBusiness, pnlDocumentsCsv, pnlViewCsv, resolveBusiness } from "@/lib/reports/package";
import { parsePeriod } from "@/lib/reports/period";
import { financeSession } from "../_lib";

export const dynamic = "force-dynamic";

/** GET /api/money/report?period=2026-10&mode=cash|accrual&business=polar|homestory|both&detail=1 — CSV of the P&L (with the previous period); `detail=1`: every document. `finance.read`, audited. */
export const GET = route(async (req: Request) => {
  const u = new URL(req.url);
  const s = await financeSession(false, null, "money.reports");
  const period = parsePeriod(u.searchParams.get("period"));
  if (!period) throw new UserError("Неверный период: нужен месяц 2026-10, квартал 2026-Q4 или год 2026.", 422);
  const mode: Mode = u.searchParams.get("mode") === "accrual" ? "accrual" : "cash";
  const biz = resolveBusiness(s, parseBusiness(u.searchParams.get("business")));
  const detail = u.searchParams.get("detail") === "1";
  const cmp = await loadComparison(period.key, mode, biz);
  const body = detail ? pnlDocumentsCsv(cmp.current) : pnlViewCsv(cmp, mode);
  await auditReportDownload(s, period.key, biz, detail ? `pnl-documents-${mode}` : `pnl-${mode}`);
  if (!body) throw new HttpError(404, "Пусто");
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="pnl-${period.key}-${mode}-${biz}${detail ? "-documents" : ""}.csv"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
});
