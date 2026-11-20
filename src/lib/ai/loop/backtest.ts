/**
 * Backtest (03-spec §7.4), минимальный: `replay(fn, date)` прогоняет решающее правило функции по снимкам `ai_proposals.facts`
 * до даты включительно и сравнивает с тем, что было на самом деле (решение Глеба и итог через N дней).
 *
 *   n                      сколько снимков проверено
 *   proposed               сколько раз правило снова предложило бы действие
 *   precision              доля «предложил бы» среди тех, где итог «лучше» или Глеб сказал «Да» (из тех, где известно)
 *   worse_rate             доля «стало хуже» среди предложенных с итогом
 *   would_have_saved_cents сколько расхода без заявок остановила бы пауза за горизонт (только ads.pause; по наблюдению)
 *
 * Изменение скилла = PR + этот прогон в CI (тест `ai-backtest`). Для рекламы на 6–12 месяцев истории нужны снимки
 * `ads_stats_daily` — это следующий шаг (П7); здесь — общий каркас и правило паузы G2.
 */
import { and, eq, lte } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../../db";
import type { AiProposal } from "../../db/schema";
import { RULES } from "../skills/meta-ads-reading/thresholds";

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v && typeof v === "object" && "value" in v) return num((v as { value: unknown }).value);
  return null;
};

/** Решающее правило функции по снимку фактов: true — предложил бы, false — нет, null — по снимку не решить. */
export type Replayer = (facts: Record<string, unknown>) => boolean | null;

export const REPLAYERS: Record<string, Replayer> = {
  /** G2: потрачено ≥ 3 целевых цен заявки за 14 дней, кликов ≥ 150, заявок в CRM 0. */
  "ads.pause": (f) => {
    const spend = num(f.spend_cents), target = num(f.target_cpl_cents), clicks = num(f.clicks), leads = num(f.crm_leads);
    if (spend === null || target === null || leads === null) return null;
    return spend >= RULES.G2.spendMult * target && (clicks ?? RULES.G2.minClicks) >= RULES.G2.minClicks && leads === 0;
  },
  /** G4 (вверх) / G3 (вниз): цена заявки против цели при достаточном числе заявок. */
  "ads.budget": (f) => {
    const cpl = num(f.cpl_cents), target = num(f.target_cpl_cents), leads = num(f.crm_leads) ?? num(f.crm_leads_week);
    if (cpl === null || target === null || leads === null) return null;
    return (cpl <= RULES.G4.ratio * target && leads >= RULES.G4.minLeads) || (cpl >= RULES.G3.ratio * target && leads >= RULES.G3.minLeads);
  },
};

export type BacktestItem = { id: string; createdAt: string; wouldPropose: boolean | null; decided: string; final: string | null };
export type BacktestReport = {
  fn: string; date: string; n: number; proposed: number; precision: number | null; worseRate: number | null; wouldHaveSavedCents: number; items: BacktestItem[];
};

const good = (p: AiProposal) => p.outcome?.final === "better" || (p.outcome?.final === undefined && ["approved", "edited", "done"].includes(p.status));
const known = (p: AiProposal) => p.outcome?.final === "better" || p.outcome?.final === "worse" || ["approved", "edited", "done", "rejected"].includes(p.status);

/** Чистый расчёт отчёта по списку снимков. */
export function replayRows(fn: string, date: string, rows: AiProposal[], replayer: Replayer = REPLAYERS[fn] ?? (() => true)): BacktestReport {
  const items: BacktestItem[] = [];
  let proposed = 0, hit = 0, knownN = 0, worse = 0, withOutcome = 0, saved = 0;
  for (const p of rows) {
    const facts = (p.facts ?? {}) as Record<string, unknown>;
    const w = replayer(facts);
    items.push({ id: p.id, createdAt: p.createdAt.toISOString(), wouldPropose: w, decided: p.status, final: p.outcome?.final ?? null });
    if (w !== true) continue;
    proposed++;
    if (known(p)) { knownN++; if (good(p)) hit++; }
    if (p.outcome && ["better", "worse", "unclear"].includes(p.outcome.final)) { withOutcome++; if (p.outcome.final === "worse") worse++; }
    if (fn === "ads.pause" && good(p)) {
      const perDay = num(facts.spend_per_day_cents);
      const horizon = p.expected?.horizonDays ?? 7;
      if (perDay !== null) saved += Math.round(perDay * horizon);
    }
  }
  return {
    fn, date, n: rows.length, proposed, precision: knownN ? Math.round((hit / knownN) * 1000) / 1000 : null,
    worseRate: withOutcome ? Math.round((worse / withOutcome) * 1000) / 1000 : null, wouldHaveSavedCents: saved, items,
  };
}

/** `replay(fn, date)`: снимки функции до конца дня `date` (Рига). */
export async function replay(fn: string, date: string): Promise<BacktestReport> {
  const end = fromZonedTime(`${date}T23:59:59.999`, "Europe/Riga");
  const P = schema.aiProposals;
  const rows = await db().select().from(P).where(and(eq(P.fn, fn), lte(P.createdAt, end))).orderBy(P.createdAt);
  return replayRows(fn, date, rows);
}
