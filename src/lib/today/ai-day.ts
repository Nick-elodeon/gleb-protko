/**
 * «ИИ за сутки» и «Что проверено» для «Сегодня» (03-spec §4.2, §4.5). Только чтение; `automation_runs` может отсутствовать в старой базе.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getRule } from "@/lib/engine";
import { t } from "@/i18n";

/** `proposed`: everything the AI proposed in 24 h, whatever became of it (round 6: «ИИ предложил за сутки: N»). */
export type AiDay = { made: number; waiting: number; cancelled: number; expired: number; proposed?: number };
export type Checked = { lastAt: Date | null; rules: { key: string; title: string; n: number }[] };

const A = schema.approvals;

export async function aiDay(now = new Date()): Promise<AiDay> {
  const since = new Date(now.getTime() - 86_400_000);
  const rows = await db().select({ status: A.status, n: sql<number>`count(*)::int` }).from(A)
    .where(and(isNull(A.requestedBy), sql`coalesce(${A.decidedAt}, ${A.createdAt}) >= ${since.toISOString()}::timestamptz`)).groupBy(A.status);
  const by = (st: string) => rows.find((r) => r.status === st)?.n ?? 0;
  return { made: by("approved"), waiting: by("pending"), cancelled: by("cancelled"), expired: by("expired"), proposed: rows.reduce((n, r) => n + r.n, 0) };
}

/** Что система проверила за сутки: журнал процессов. Пусто — значит, не проверяла: экран не должен утверждать обратное. */
export async function checkedToday(now = new Date()): Promise<Checked> {
  const since = new Date(now.getTime() - 86_400_000);
  try {
    const rows = (await db().execute(sql`select rule_key, count(*)::int as n, max(coalesce(finished_at, started_at)) as last from automation_runs
      where status in ('succeeded', 'skipped') and coalesce(finished_at, started_at) > ${since.toISOString()}::timestamptz group by rule_key order by n desc limit 12`)) as unknown as { rule_key: string; n: number; last: Date }[];
    const lastAt = rows.reduce<Date | null>((m, r) => (!m || new Date(r.last) > m ? new Date(r.last) : m), null);
    return { lastAt, rules: rows.map((r) => ({ key: r.rule_key, title: getRule(r.rule_key)?.title ?? t("today.aiDay.sluzhebnayaProverka"), n: r.n })) };
  } catch {
    return { lastAt: null, rules: [] };
  }
}
