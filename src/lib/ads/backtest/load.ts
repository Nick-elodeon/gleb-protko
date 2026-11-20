/**
 * Расчёт backtest по истории рекламы (загрузка — `numbers/ads-history.ts`: граница чисел)
 * и кэш результата в `settings` (`ads.backtest.pause`, по бизнесу).
 * Расчёт дешёвый (секунды), но пересчитываем раз в сутки (`ai-loop` / `adsbt`) и по необходимости при открытии экрана.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { ymd } from "../../time";
import { loadHistory } from "../../numbers/ads-history";
import { BACKTEST_VERSION, runPauseBacktest, type PauseBacktest } from "./engine";

export { loadHistory, HISTORY_DAYS } from "../../numbers/ads-history";

export const BACKTEST_KEY = "ads.backtest.pause";
const STALE_MS = 26 * 3_600_000;
const BUSINESSES: Business[] = ["polar", "homestory"];

export async function computePauseBacktest(business: Business, today: string): Promise<PauseBacktest> {
  return runPauseBacktest(await loadHistory(business, today));
}

type Stored = { at: string; report: PauseBacktest };

async function readStored(business: Business): Promise<Stored | null> {
  const [row] = await db().select({ v: schema.settings.value }).from(schema.settings).where(and(eq(schema.settings.key, BACKTEST_KEY), eq(schema.settings.business, business)));
  const v = row?.v as Stored | undefined;
  return v?.report?.version === BACKTEST_VERSION ? v : null;
}

async function store(business: Business, report: PauseBacktest, now: Date): Promise<void> {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${BACKTEST_KEY}, ${business}, ${JSON.stringify({ at: now.toISOString(), report })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}

/** Свежий отчёт бизнеса: из кэша, если ему меньше суток, иначе пересчёт. */
export async function getPauseBacktest(business: Business, now = new Date()): Promise<PauseBacktest> {
  const cur = await readStored(business);
  if (cur && now.getTime() - Date.parse(cur.at) < STALE_MS) return cur.report;
  const report = await computePauseBacktest(business, ymd(now));
  await store(business, report, now);
  return report;
}

/** Ночная задача: пересчитать обоих бизнесов. */
export async function refreshPauseBacktests(now = new Date()): Promise<Record<string, { n: number; precision: number | null }>> {
  const out: Record<string, { n: number; precision: number | null }> = {};
  for (const b of BUSINESSES) {
    const r = await computePauseBacktest(b, ymd(now));
    await store(b, r, now);
    out[b] = { n: r.n, precision: r.precision };
  }
  return out;
}
