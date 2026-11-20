/**
 * Повышение и автопонижение уровня функций ИИ (03-spec §7.4). Уровень — `automation_rules` с ключом `ai.<fn>`.
 *
 *   readiness(fn)  критерии повышения до 4: ≥14 дней, n ≥ 30, «хуже» ≤ 10 %, правок ≤ 20 % (для текстов), 0 сбоев за 30 дней.
 *                  Сама карточка `rule.level_change` — П3; здесь только «готово / чего не хватает».
 *   autoDemote()   немедленно и без вопроса: до 3 — два «хуже» подряд, или «Нет» > 30 % за 14 дней, или сбой; до 1 — 3 сбоя за 30 дней.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { AiProposal, Business } from "../../db/schema";
import { levelKey } from "./autonomy";

const P = () => schema.aiProposals;
const DAY = 86_400_000;

export const PROMOTE = { minDays: 14, minN: 30, maxWorseRate: 0.1, maxEditRate: 0.2, incidentDays: 30 } as const;
export const DEMOTE = { worseInRow: 2, rejectRate: 0.3, rejectWindowDays: 14, incidentsTo1: 3 } as const;
const TEXT_FNS = /^(reply|post|content|caption|brief)\b/;

/** Сбой: действие отменили после выполнения или исполнитель упал. */
const isIncident = (p: Pick<AiProposal, "status">) => p.status === "reverted" || p.status === "failed";

export type Readiness = { ok: boolean; days: number; n: number; worseRate: number | null; editRate: number | null; incidents: number; missing: string[] };

/** Чистый расчёт по списку предложений функции (новые сверху не обязательно). */
export function readinessOf(rows: Pick<AiProposal, "status" | "createdAt" | "decisionEdit" | "outcome" | "decidedAt">[], fn: string, now = new Date()): Readiness {
  const first = rows.reduce<Date | null>((m, r) => (!m || r.createdAt < m ? r.createdAt : m), null);
  const days = first ? Math.floor((now.getTime() - first.getTime()) / DAY) : 0;
  const n = rows.length;
  const finals = rows.map((r) => r.outcome?.final).filter((f) => f === "better" || f === "worse" || f === "unclear");
  const worseRate = finals.length ? finals.filter((f) => f === "worse").length / finals.length : null;
  const decided = rows.filter((r) => r.decidedAt && r.status !== "rejected");
  const editRate = decided.length ? decided.filter((r) => r.decisionEdit || r.status === "edited").length / decided.length : null;
  const incidents = rows.filter((r) => isIncident(r) && r.createdAt.getTime() > now.getTime() - PROMOTE.incidentDays * DAY).length;
  const missing: string[] = [];
  if (days < PROMOTE.minDays) missing.push(`ещё ${PROMOTE.minDays - days} дн. наблюдения`);
  if (n < PROMOTE.minN) missing.push(`ещё ${PROMOTE.minN - n} предложений`);
  if (worseRate !== null && worseRate > PROMOTE.maxWorseRate) missing.push("слишком часто становилось хуже");
  if (TEXT_FNS.test(fn) && editRate !== null && editRate > PROMOTE.maxEditRate) missing.push("слишком часто вы правили текст");
  if (incidents > 0) missing.push("были сбои за 30 дней");
  return { ok: missing.length === 0, days, n, worseRate, editRate, incidents, missing };
}

export async function readiness(fn: string, business: Business | null, now = new Date()): Promise<Readiness> {
  const rows = await db().select().from(P()).where(and(eq(P().fn, fn), business ? eq(P().business, business) : undefined, sql`${P().status} not in ('cancelled')`));
  return readinessOf(rows, fn, now);
}

/** Поставить уровень функции (владелец через «Без моего Да» или автопонижение). */
export async function setFnLevel(fn: string, business: Business | null, level: 0 | 1 | 2 | 3 | 4, by: string | null, reason?: string): Promise<void> {
  const R = schema.automationRules;
  const params = reason ? { lastChange: { at: new Date().toISOString(), level, reason } } : {};
  await db().insert(R).values({ key: levelKey(fn), business: business ?? "", enabled: true, level, params, engine: false, updatedBy: by, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [R.key, R.business], set: { level, enabled: true, updatedBy: by, updatedAt: new Date(), params: sql`${R.params} || ${JSON.stringify(params)}::jsonb` } });
}

/** Чистое правило понижения по последним предложениям функции (новые первыми). */
export function demotionOf(recent: Pick<AiProposal, "status" | "createdAt" | "outcome" | "decidedAt">[], now = new Date()): { to: 1 | 3; reason: string } | null {
  const in30 = recent.filter((r) => r.createdAt.getTime() > now.getTime() - 30 * DAY);
  const incidents = in30.filter(isIncident).length;
  if (incidents >= DEMOTE.incidentsTo1) return { to: 1, reason: `${incidents} сбоя за 30 дней` };
  const finals = recent.filter((r) => r.outcome && r.outcome.final !== "n/a" && r.outcome.final !== "too_little_data").slice(0, DEMOTE.worseInRow);
  if (finals.length === DEMOTE.worseInRow && finals.every((r) => r.outcome!.final === "worse")) return { to: 3, reason: "Два раза подряд стало хуже" };
  const in14 = recent.filter((r) => r.decidedAt && r.createdAt.getTime() > now.getTime() - DEMOTE.rejectWindowDays * DAY);
  if (in14.length >= 5 && in14.filter((r) => r.status === "rejected").length / in14.length > DEMOTE.rejectRate) return { to: 3, reason: "Вы отклонили больше 30 % за 14 дней" };
  if (incidents > 0) return { to: 3, reason: "Был сбой" };
  return null;
}

/** Пройти по функциям на уровне 4 и понизить, где надо. */
export async function autoDemote(now = new Date()): Promise<{ key: string; to: number; reason: string }[]> {
  const R = schema.automationRules;
  const rules = await db().select().from(R).where(and(sql`${R.key} like 'ai.%'`, gte(R.level, 4)));
  const out: { key: string; to: number; reason: string }[] = [];
  for (const r of rules) {
    const fn = r.key.slice(3);
    const recent = await db().select().from(P()).where(and(eq(P().fn, fn), r.business ? eq(P().business, r.business as Business) : undefined, inArray(P().status, ["done", "reverted", "failed", "rejected", "approved", "edited"])))
      .orderBy(desc(P().createdAt)).limit(50);
    const d = demotionOf(recent, now);
    if (!d) continue;
    await setFnLevel(fn, (r.business || null) as Business | null, d.to, null, d.reason);
    out.push({ key: r.key, to: d.to, reason: d.reason });
  }
  return out;
}
