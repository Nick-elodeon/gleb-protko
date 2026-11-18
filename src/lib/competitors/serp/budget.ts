/** Monthly spend of the SERP provider (M5-1): the limit is checked BEFORE every call; the counter is `serp_snapshots.cost_micros`. */
import { and, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ymd } from "@/lib/time";

export const monthKey = (now: Date) => ymd(now).slice(0, 7);
const nextMonth = (k: string) => { const [y, m] = k.split("-").map(Number) as [number, number]; return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`; };

/** Everything the provider charged in the Riga month of `now`, in millionths of a USD, both businesses together. */
export async function monthSpendMicros(now: Date): Promise<number> {
  const k = monthKey(now);
  const [r] = await db().select({ s: sql<number>`coalesce(sum(${schema.serpSnapshots.costMicros}), 0)::float` }).from(schema.serpSnapshots)
    .where(and(gte(schema.serpSnapshots.day, `${k}-01`), lt(schema.serpSnapshots.day, nextMonth(k))));
  return Math.round(r?.s ?? 0);
}

/** May one more call (planned price `estMicros`) be made? */
export const withinLimit = (spentMicros: number, estMicros: number, limitMicros: number) => spentMicros + estMicros <= limitMicros;
