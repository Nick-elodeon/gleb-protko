/**
 * Currency for ad money (13 P1-13, MARKETING-PLAN §5.3). Targets and sums are in EUR. A cabinet that is not in EUR (Meta cannot
 * change a cabinet currency) is never added to EUR silently: the view `ads_daily_v` converts a row by the DAILY ECB reference
 * rate (`fx_daily`, units of currency per 1 EUR; weekends and holidays take the latest earlier rate, at most 10 days back) and
 * keeps a row without any rate out of the sums with `fx_missing = true`. The screen then says «нужен курс USD».
 * ECB is the only source; the owner may enter a manual rate (`source = manual`, audited) and an ECB load never overwrites it.
 */
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { mutate, withTx, type Actor } from "@/lib/mutate";

type FetchLike = typeof fetch;
let fxFetch: FetchLike = (...a) => fetch(...a);
/** Tests (and nothing else) replace the network. */
export function setFxFetch(f: FetchLike | null) { fxFetch = f ?? ((...a) => fetch(...a)); }

export const ECB_DAILY = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export const ECB_HIST_90D = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";
export const FX_LOOKBACK_DAYS = 10;

export type EcbDay = { day: string; rates: Record<string, number> };

/** `<Cube time="2026-11-17"><Cube currency="USD" rate="1.0734"/>…` (daily file: one day; 90d file: many). */
export function parseEcbXml(xml: string): EcbDay[] {
  const out: EcbDay[] = [];
  const re = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>([\s\S]*?)<\/Cube>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const rates: Record<string, number> = {};
    const r = /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]\s*\/>/g;
    for (let x = r.exec(m[2]); x; x = r.exec(m[2])) { const v = Number(x[2]); if (v > 0) rates[x[1]] = v; }
    if (Object.keys(rates).length) out.push({ day: m[1], rates });
  }
  return out;
}

/** Load ECB rates (`hist: true` — the last 90 days, for a first connection). Manual rows stay. */
export async function syncEcbRates(opts: { hist?: boolean } = {}): Promise<{ days: number; rows: number }> {
  let xml: string;
  try {
    const res = await fxFetch(opts.hist ? ECB_HIST_90D : ECB_DAILY, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    xml = await res.text();
  } catch (e) {
    throw new Error(`Курс ЕЦБ не загрузился: ${e instanceof Error ? e.message.slice(0, 120) : "ошибка сети"}`);
  }
  const days = parseEcbXml(xml);
  let rows = 0;
  for (const d of days) {
    for (const [currency, rate] of Object.entries(d.rates)) {
      const r = await db().insert(schema.fxDaily).values({ day: d.day, currency, rate: String(rate), source: "ecb" })
        .onConflictDoUpdate({ target: [schema.fxDaily.day, schema.fxDaily.currency], set: { rate: String(rate), fetchedAt: new Date() }, setWhere: eq(schema.fxDaily.source, "ecb") }).returning({ c: schema.fxDaily.currency });
      rows += r.length;
    }
  }
  return { days: days.length, rows };
}

const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Rate on a day (latest earlier within the lookback), or null. EUR is always 1. */
export async function rateFor(currency: string, day: string): Promise<number | null> {
  const c = currency.toUpperCase();
  if (c === "EUR") return 1;
  const [r] = await db().select({ rate: schema.fxDaily.rate }).from(schema.fxDaily)
    .where(and(eq(schema.fxDaily.currency, c), lte(schema.fxDaily.day, day), gte(schema.fxDaily.day, dayAdd(day, -FX_LOOKBACK_DAYS)))).orderBy(desc(schema.fxDaily.day)).limit(1);
  return r ? Number(r.rate) : null;
}

/** Native cents → EUR cents, or null without a rate. */
export async function toEurCents(nativeCents: number, currency: string, day: string): Promise<number | null> {
  const r = await rateFor(currency, day);
  return r === null ? null : Math.round(nativeCents / r);
}

/** The pure part of the conversion (tests, previews). */
export const convertCents = (nativeCents: number, rate: number) => Math.round(nativeCents / rate);

/** Currencies of enabled cabinets that have stats days without a rate: the screen says «нужен курс …». */
export async function missingRates(): Promise<{ currency: string; days: number; from: string; to: string }[]> {
  const rows = await db().execute(sql`
    select s.currency as currency, count(distinct s.date)::int as days, min(s.date)::text as "from", max(s.date)::text as "to"
    from ads_stats_daily s
    where s.currency <> 'EUR' and not exists (select 1 from fx_daily f where f.currency = s.currency and f.day <= s.date and f.day >= s.date - ${FX_LOOKBACK_DAYS}::int)
    group by s.currency order by s.currency`);
  return rows as unknown as { currency: string; days: number; from: string; to: string }[];
}

/** Does an enabled non-EUR cabinet exist without any rate for its currency? (connection screen: «нужен курс»). */
export async function accountsNeedingRate(): Promise<{ accountId: string; name: string; currency: string }[]> {
  const rows = await db().select({ accountId: schema.adAccounts.externalId, name: schema.adAccounts.name, currency: schema.adAccounts.currency }).from(schema.adAccounts)
    .where(and(eq(schema.adAccounts.syncEnabled, true), sql`${schema.adAccounts.currency} <> 'EUR'`));
  const out = [];
  for (const a of rows) if ((await rateFor(a.currency, new Date().toISOString().slice(0, 10))) === null) out.push(a);
  return out;
}

/** The owner's own rate for a day and currency (audited). It beats ECB and is never overwritten by it. */
export async function setManualRate(i: { currency: string; day: string; rate: number; actor: Actor }): Promise<void> {
  const c = i.currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(c) || c === "EUR") throw new Error("Укажите валюту кабинета, не евро.");
  if (!(i.rate > 0) || i.rate > 100_000) throw new Error("Курс должен быть положительным числом: сколько единиц валюты за 1 €.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.day)) throw new Error("Неверная дата курса.");
  await withTx(async (tx) => {
    await tx.insert(schema.fxDaily).values({ day: i.day, currency: c, rate: String(i.rate), source: "manual" })
      .onConflictDoUpdate({ target: [schema.fxDaily.day, schema.fxDaily.currency], set: { rate: String(i.rate), source: "manual", fetchedAt: new Date() } });
    await mutate(tx, { entityType: "fx_rate", entityId: `${c}:${i.day}`, action: "update", actor: i.actor, changes: { rate: [null, i.rate], source: [null, "manual"] } });
  });
}
