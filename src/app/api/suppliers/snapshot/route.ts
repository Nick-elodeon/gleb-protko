import { route, json } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { importSnapshot } from "@/lib/suppliers/import";
import { ownerSession } from "../../integrations/meta-ads/_lib";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX = 40 * 1024 * 1024;

/**
 * «Настройки → Поставщики → Запасные цены»: the owner uploads a price snapshot file (JSON of a crawl of a supplier portal). It is the
 * fallback when the supplier does not answer; live prices always win. Owner only.
 */
export const POST = route(async (req: Request) => {
  await ownerSession();
  const raw = await req.text();
  if (!raw.trim()) throw new HttpError(400, t("suppliers.snap.empty"));
  if (raw.length > MAX) throw new HttpError(413, t("suppliers.snap.big"));
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new HttpError(422, t("suppliers.snap.bad")); }
  if (!data || typeof data !== "object") throw new HttpError(422, t("suppliers.snap.bad"));
  const report = await importSnapshot(data as Record<string, unknown>);
  if (!report.length || report.every((r) => r.products === 0)) throw new HttpError(422, t("suppliers.snap.none"));
  return json({ ok: true, report });
});
