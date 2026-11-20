/**
 * Автопауза рекламы, уровень 4 (03-spec §7.4, §7.5 P1): готово ли к повышению и есть ли исполнитель.
 *
 *   pauseCriteria(business)      критерии §7.4 из тени (живые предложения `ads.pause`) + backtest: ≥ 14 дней наблюдения, ≥ 30 случаев,
 *                                «хуже» ≤ 10 %, верно ≥ 80 % (по backtest), 0 сбоев за 30 дней. Ничего не включает.
 *   adsPauseExecutor(business)   есть ли, КЕМ ставить паузу: право `ads_management` у токена Meta, включённые `ads.actions`, потолки
 *                                (S5) и исполнитель, который читает уровень 4 (`FN_SPECS['ads.pause'].selfDo`).
 *   adsPauseLevelCheck(business) критерии выполнены И исполнитель есть → карточка `rule.level_change`; иначе карточки нет.
 *   adsPauseStatus(business)     всё вместе для экрана «Без моего Да».
 * Автоматически не включается ничего: уровень меняется только «Да» владельца на карточке.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db";
import type { AiProposal, Business } from "../../db/schema";
import { loadFeatureFlags } from "../../auth/flags";
import { loadCapabilities } from "../../decisions/access";
import { capsStatus } from "../actions/caps";
import { FN_SPECS } from "../../ai/loop/autonomy";
import { PROMOTE, readinessOf } from "../../ai/loop/levels";
import { ymd } from "../../time";
import { getPauseBacktest, loadHistory } from "./load";
import { outcomeOf, type History, type PauseBacktest } from "./engine";

export const FN = "ads.pause";
/** Верно (по backtest) не меньше: P1 §7.5. */
export const MIN_PRECISION = 0.8;
/** Опорная цена заявки для «неясно», если цели не было: 20 €. */
const DEFAULT_REF_CENTS = 2000;

export type ShadowPauseStats = { proposals: number; resolved: number; worse: number; decided: number };

/** Итог каждого предложения «пауза» из тени тем же `outcomeOf`, что и в backtest: что случилось с объектом за неделю после него. */
export function shadowStats(rows: Pick<AiProposal, "subjectId" | "createdAt" | "payload">[], h: History): ShadowPauseStats {
  let resolved = 0, worse = 0, decided = 0;
  const seen = new Set<string>();
  for (const p of rows) {
    const id = p.subjectId;
    if (!id) continue;
    const day = ymd(p.createdAt);
    if (seen.has(`${id}:${day}`)) continue; // тень и карточка правила по одному объекту за день — один случай
    seen.add(`${id}:${day}`);
    const platform = (p.payload as { platform?: string }).platform === "google" ? "google" : "meta";
    const level = h.campaigns.some((c) => c.platform === platform && c.id === id) ? "campaign" : h.ads.some((a) => a.adId === id) ? "ad" : null;
    if (!level) continue;
    const ref = [...h.targets].reverse().find((x) => x.from <= day)?.cents ?? DEFAULT_REF_CENTS;
    const o = outcomeOf(h, { level, platform, objectId: id, refCplCents: ref }, day);
    if (o.outcome === "pending") continue;
    resolved++;
    if (o.outcome === "worse") { worse++; decided++; } else if (o.outcome === "right" || o.outcome === "stopped") decided++;
  }
  return { proposals: rows.length, resolved, worse, decided };
}

export type Check = { key: "days" | "n" | "precision" | "worse" | "incidents"; ok: boolean; have: number | null; need: number };
export type PauseCriteria = {
  ok: boolean; checks: Check[];
  days: number; n: number; shadowN: number; backtestN: number; worseRate: number | null; precision: number | null; incidents: number;
  /** Чего ещё нет, в числах для текста: дни наблюдения и случаи. */
  moreDays: number; moreCases: number;
};

/** Чистый расчёт критериев. */
export function criteriaOf(p: { shadowDays: number; incidents: number; shadow: ShadowPauseStats; backtest: Pick<PauseBacktest, "n" | "precision" | "worse" | "right" | "stopped"> }): PauseCriteria {
  const btDecided = p.backtest.right + p.backtest.stopped + p.backtest.worse;
  const decided = btDecided + p.shadow.decided;
  const worse = p.backtest.worse + p.shadow.worse;
  const worseRate = decided ? worse / decided : null;
  const n = p.backtest.n + p.shadow.resolved;
  const checks: Check[] = [
    { key: "days", ok: p.shadowDays >= PROMOTE.minDays, have: p.shadowDays, need: PROMOTE.minDays },
    { key: "n", ok: n >= PROMOTE.minN, have: n, need: PROMOTE.minN },
    { key: "precision", ok: p.backtest.precision !== null && p.backtest.precision >= MIN_PRECISION, have: p.backtest.precision, need: MIN_PRECISION },
    { key: "worse", ok: worseRate !== null && worseRate <= PROMOTE.maxWorseRate, have: worseRate, need: PROMOTE.maxWorseRate },
    { key: "incidents", ok: p.incidents === 0, have: p.incidents, need: 0 },
  ];
  return {
    ok: checks.every((c) => c.ok), checks, days: p.shadowDays, n, shadowN: p.shadow.resolved, backtestN: p.backtest.n, worseRate, precision: p.backtest.precision, incidents: p.incidents,
    moreDays: Math.max(0, PROMOTE.minDays - p.shadowDays), moreCases: Math.max(0, PROMOTE.minN - n),
  };
}

export async function pauseCriteria(business: Business, now = new Date()): Promise<PauseCriteria> {
  const P = schema.aiProposals;
  const rows = await db().select().from(P).where(and(eq(P.fn, FN), eq(P.business, business)));
  const live = rows.filter((r) => r.status !== "cancelled");
  const base = readinessOf(live, FN, now);
  const shadowRows = live.filter((r) => r.status === "shadow" || r.source === "rule");
  const backtest = await getPauseBacktest(business, now);
  // история для тени нужна, только если тень есть; берём с запасом, чтобы покрыть все дни наблюдения
  const shadow = shadowRows.length ? shadowStats(shadowRows, await loadHistory(business, ymd(now), 200)) : { proposals: 0, resolved: 0, worse: 0, decided: 0 };
  return criteriaOf({ shadowDays: base.days, incidents: base.incidents, shadow, backtest });
}

export type ExecutorMissing = "right" | "actions" | "caps" | "consumer";
export type ExecutorStatus = { ok: boolean; missing: ExecutorMissing[] };

/** Есть ли реальный исполнитель автопаузы. Без любого из четырёх условий карточку уровня 4 не показываем. */
export async function adsPauseExecutor(business: Business): Promise<ExecutorStatus> {
  const [cap, flags, caps] = await Promise.all([loadCapabilities(), loadFeatureFlags(), capsStatus(business)]);
  const missing: ExecutorMissing[] = [];
  if (!cap.adsWrite) missing.push("right");
  if (flags["ads.actions"] !== true) missing.push("actions");
  if (!caps.ok) missing.push("caps");
  if (FN_SPECS[FN]?.selfDo !== true) missing.push("consumer");
  return { ok: missing.length === 0, missing };
}

export type PauseStatus = { business: Business; criteria: PauseCriteria; executor: ExecutorStatus; backtest: PauseBacktest };

export async function adsPauseStatus(business: Business, now = new Date()): Promise<PauseStatus> {
  const [criteria, executor, backtest] = await Promise.all([pauseCriteria(business, now), adsPauseExecutor(business), getPauseBacktest(business, now)]);
  return { business, criteria, executor, backtest };
}

/**
 * Критерии выполнены и исполнитель есть → карточка «Пусть ИИ сам ставит на паузу убыточное?» (одна на бизнес, повтор не плодит).
 * Возвращает id карточки или null. Сама ничего не включает: уровень 4 ставится после «Да» владельца (`applyLevelChange`).
 */
export async function adsPauseLevelCheck(business: Business, now = new Date()): Promise<string | null> {
  const [c, ex] = await Promise.all([pauseCriteria(business, now), adsPauseExecutor(business)]);
  if (!c.ok || !ex.ok) return null;
  const { requestAdsPauseLevelCard } = await import("../../decisions/level-change");
  return requestAdsPauseLevelCard(business, c, now);
}

/** Обход для воркера: оба бизнеса. */
export async function adsPauseLevelSweep(now = new Date()): Promise<string[]> {
  const made: string[] = [];
  for (const b of ["polar", "homestory"] as const) { const id = await adsPauseLevelCheck(b, now); if (id) made.push(id); }
  return made;
}
