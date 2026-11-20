/**
 * Откуда у бизнеса данные рекламы: кабинет подключён (`ad_accounts`), данные есть только из файла/скрипта, или рекламы нет вовсе.
 * Экраны владельца говорят это словами, а не показывают пустые таблицы (у Polar рекламного кабинета нет).
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { hasAdData } from "./repo";

export type AdSource = { business: Business; state: "cabinet" | "data_only" | "none"; cabinets: { platform: string; name: string }[] };

export async function adSources(businesses: Business[]): Promise<AdSource[]> {
  const out: AdSource[] = [];
  for (const business of businesses) {
    const accs = await db().select({ platform: schema.adAccounts.platform, name: schema.adAccounts.name }).from(schema.adAccounts)
      .where(and(eq(schema.adAccounts.defaultBusiness, business), eq(schema.adAccounts.syncEnabled, true)));
    const data = await hasAdData({ biz: [business], unassigned: false });
    out.push({ business, state: accs.length ? "cabinet" : data ? "data_only" : "none", cabinets: accs });
  }
  return out;
}

const NAME: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };
/** Строка для владельца: что с рекламой бизнеса. */
export function sourceLine(s: AdSource): string {
  if (s.state === "none") return `У ${NAME[s.business]} рекламного кабинета нет: оценивать пока нечего.`;
  if (s.state === "data_only") return `У ${NAME[s.business]} кабинет не подключён, данные загружены из файла или скрипта.`;
  return `${NAME[s.business]}: кабинет подключён.`;
}
