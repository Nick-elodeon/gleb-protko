import { route } from "@/lib/http";
import { UserError } from "@/lib/crm/errors";
import { buildAccountantPackage, parseBusiness } from "@/lib/reports/package";
import { financeSession } from "../_lib";

export const dynamic = "force-dynamic";

/** GET /api/money/package?period=2026-10&business=both — ZIP for the accountant (`finance.read`, the business is checked, the download is audited). */
export const GET = route(async (req: Request) => {
  const u = new URL(req.url);
  const s = await financeSession(false, null, "money.reports");
  const period = u.searchParams.get("period");
  if (!period) throw new UserError("Укажите период.", 422);
  const { zip, filename } = await buildAccountantPackage(s, period, parseBusiness(u.searchParams.get("business")));
  return new Response(new Uint8Array(zip), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${filename}"`, "content-length": String(zip.length), "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
});
