/**
 * Процесс 32 `autopilot.level_suggestions` (SPEC §6): предложить владельцу повысить уровень процесса «Спросить меня» → «Сам»,
 * когда за 30 дней не меньше `minDecisions` решений и не меньше 90 % из них утверждены БЕЗ правок. Сам уровень процесс не
 * меняет: он кладёт в «Решения» карточку `rule.level_change`; уровень меняется только после «Принять» владельцем.
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { withTx } from "../mutate";
import { requestApproval } from "../approvals/service";
import { allRules, ruleConfig } from "../engine/registry";
import { catalogByKey } from "../autopilot/catalog";
import { LEVEL_WORD, type Level } from "../autopilot/levels";

export const SUGGEST_DEFAULTS = { minDecisions: 10, share: 0.9, days: 30 };

export type ProcessStat = { ruleKey: string; decided: number; clean: number; edited: number; rejected: number; share: number };

/** Решения по процессам за период: утверждено без правок / с правками / отклонено. Связь решения с процессом — `automation_runs`. */
export async function approvalStats(now: Date, days = SUGGEST_DEFAULTS.days): Promise<ProcessStat[]> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const A = schema.approvals, R = schema.automationRuns;
  const rows = await db().select({
    ruleKey: R.ruleKey,
    clean: sql<number>`count(*) filter (where ${A.status} = 'approved' and ${A.editedPayload} is null)::int`,
    edited: sql<number>`count(*) filter (where ${A.status} = 'approved' and ${A.editedPayload} is not null)::int`,
    rejected: sql<number>`count(*) filter (where ${A.status} = 'rejected')::int`,
  }).from(A).innerJoin(R, sql`(${R.approvalId} = ${A.id} or ${A.runId} = ${R.id})`)
    .where(and(inArray(A.status, ["approved", "rejected"]), gte(A.decidedAt, since), sql`${A.kind} <> 'rule.level_change'`))
    .groupBy(R.ruleKey);
  return rows.map((r) => { const decided = r.clean + r.edited + r.rejected; return { ruleKey: r.ruleKey, decided, clean: r.clean, edited: r.edited, rejected: r.rejected, share: decided ? r.clean / decided : 0 }; });
}

export type Suggestion = { ruleKey: string; title: string; from: Level; to: Level; stat: ProcessStat };

/** Кому можно предложить: процесс на движке, включён, уровень «Спросить меня», потолок позволяет «Сам», статистика проходит порог. */
export async function levelSuggestions(now: Date, p: Partial<typeof SUGGEST_DEFAULTS> = {}): Promise<Suggestion[]> {
  const cfgP = { ...SUGGEST_DEFAULTS, ...p };
  const stats = await approvalStats(now, cfgP.days);
  const out: Suggestion[] = [];
  for (const s of stats) {
    if (s.decided < cfgP.minDecisions || s.share < cfgP.share) continue;
    const def = allRules().find((r) => r.key === s.ruleKey);
    if (!def) continue;
    const cfg = await ruleConfig(s.ruleKey);
    const max = Math.min(def.maxLevel, catalogByKey(s.ruleKey)?.maxLevel ?? 4);
    if (!cfg.engine || !cfg.enabled || cfg.level !== 3 || max < 4) continue;
    out.push({ ruleKey: s.ruleKey, title: catalogByKey(s.ruleKey)?.title ?? def.title, from: 3, to: 4, stat: s });
  }
  return out;
}

const month = (d: Date) => d.toISOString().slice(0, 7);
const pct = (v: number) => `${Math.round(v * 100)} %`;

/** Положить предложения в «Решения». Одно предложение на процесс и месяц (повтор — тот же ключ, дубля нет; отклонённое не возвращается до следующего месяца). */
export async function requestLevelSuggestions(now: Date, p: Partial<typeof SUGGEST_DEFAULTS> = {}): Promise<{ suggested: string[] }> {
  const list = await levelSuggestions(now, p);
  const suggested: string[] = [];
  for (const s of list) {
    const key = `level_suggestion:${s.ruleKey}:${s.to}:${month(now)}`;
    const [ex] = await db().select({ id: schema.approvals.id }).from(schema.approvals).where(eq(schema.approvals.dedupeKey, key));
    if (ex) continue;
    await withTx((tx) => requestApproval(tx, {
      kind: "rule.level_change", entity: null, business: catalogByKey(s.ruleKey)?.business ?? null,
      title: `Процесс «${s.title}»: повысить до «${LEVEL_WORD[s.to]}»?`,
      summary: `За 30 дней вы утвердили ${s.stat.clean} из ${s.stat.decided} решений без правок (${pct(s.stat.share)}).`,
      payload: { ruleKey: s.ruleKey, fromLevel: s.from, toLevel: s.to }, preview: { process: s.title, from: LEVEL_WORD[s.from], to: LEVEL_WORD[s.to] },
      why: `Правок почти не было: ${s.stat.clean} без правок, ${s.stat.edited} с правками, ${s.stat.rejected} отклонено. Можно не спрашивать каждый раз: процесс пишет в журнал, а вы видите итог в сводке.`,
      risk: "low", reversible: true, requestedBy: null, assigneeRole: "owner", dedupeKey: key,
      checks: [{ label: `Не менее ${p.minDecisions ?? SUGGEST_DEFAULTS.minDecisions} решений за 30 дней`, ok: true }, { label: "Не менее 90 % без правок", ok: true }],
    }));
    suggested.push(s.ruleKey);
  }
  return { suggested };
}
