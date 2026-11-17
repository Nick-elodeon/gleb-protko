/**
 * Рекламные данные: привязка кампаний к брендам (запись). ЧТЕНИЕ — только через `./repo` (единая точка, представление `ads_daily_v`);
 * имена читателей реэкспортируются отсюда, чтобы старые импорты работали.
 * Кампании без бренда видят только те, у кого есть оба бизнеса (владелец, управляющий): они отвечают за распределение.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { userActor, withTx, mutate } from "../mutate";

const T = schema.adsAdDaily;

export {
  PERIODS, clampDays, dayAdd, adScope, loadAdRows, loadAdReport, freshness, hasAdData, unassignedCampaigns, adsDaySummary,
  type AdsScope, type LoadedReport,
} from "./repo";

/**
 * Привязать кампанию к бренду (или снять привязку). Не угадывается по имени: решает человек.
 * Только владелец/управляющий с обоими бизнесами; запись в журнал.
 */
export async function assignCampaign(s: Pick<Session, "businesses" | "userId" | "role">, campaignId: string, business: Business | null): Promise<number> {
  if (s.businesses.length < 2 || (s.role !== "owner" && s.role !== "manager")) throw new UserError("Привязывать кампании к брендам могут владелец и управляющий.", 403);
  if (business && !s.businesses.includes(business)) throw new UserError("Нет доступа к этому бренду.", 403);
  if (!campaignId || campaignId.length > 200) throw new UserError("Не указана кампания.");
  return withTx(async (tx) => {
    const res = await tx.update(T).set({ business }).where(eq(T.campaignId, campaignId)).returning({ id: T.id });
    if (res.length) await mutate(tx, { entityType: "ads_campaign", entityId: campaignId, action: "update", actor: userActor(s.userId), changes: { business: [null, business] } });
    return res.length;
  });
}

