/** The scheduled jobs of the competitors lane (M5). Every one is gated by the flag `ads.competitors` and idempotent; the worker only wires them (`src/worker/index.ts`). */
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { ymd } from "@/lib/time";

export const BUSINESSES: Business[] = ["polar", "homestory"];
export const competitorsOn = async () => (await loadFeatureFlags())["ads.competitors"] === true;

export async function jobSerpDaily(slot: "morning" | "noon" | "evening", now = new Date(), businesses?: Business[]) {
  if (!(await competitorsOn())) return { skipped: "flag" as const };
  const { runSerpSlot } = await import("./serp/run");
  return runSerpSlot(slot, { now, businesses });
}

export async function jobAdLibrary(now = new Date()) {
  if (!(await competitorsOn())) return { skipped: "flag" as const };
  const { syncAdLibrary } = await import("./adlibrary/api");
  const out = [];
  for (const b of BUSINESSES) out.push(await syncAdLibrary(b, { now }));
  return { runs: out };
}

export async function jobAuctionReminder(now = new Date()) {
  if (!(await competitorsOn())) return { skipped: "flag" as const };
  const { auctionReminder } = await import("./auction/import");
  const made: Business[] = [];
  for (const b of BUSINESSES) {
    // only for a business that has a Google cabinet bound or competitors to watch
    const has = (await db().select({ id: schema.adAccounts.externalId }).from(schema.adAccounts)).length > 0 || (await db().select({ id: schema.competitors.id }).from(schema.competitors)).length > 0;
    if (has && (await auctionReminder(b, now, ymd(now)))) made.push(b);
  }
  return { tasks: made };
}

export async function jobDigest(now = new Date()) {
  if (!(await competitorsOn())) return { skipped: "flag" as const };
  const { buildCompetitorDigest, sendCompetitorDigest } = await import("./digest");
  const out: { business: Business; mode?: string; sent: number }[] = [];
  for (const b of BUSINESSES) {
    const d = await buildCompetitorDigest(b, { now });
    out.push({ business: b, mode: d?.mode, sent: d ? await sendCompetitorDigest(b, d, now).catch(() => 0) : 0 });
  }
  return { digests: out };
}

export async function jobRetention(now = new Date()) {
  const { runCompetitorRetention } = await import("./retention");
  return runCompetitorRetention(now);
}

/** 1st of the month: a manual task per business, Google Ads Transparency Center has no public API (`04` §1.2). */
export async function jobTransparency(now = new Date()) {
  if (!(await competitorsOn())) return { skipped: "flag" as const };
  const { createAutoTask } = await import("@/lib/crm/tasks");
  const made: Business[] = [];
  for (const b of BUSINESSES) {
    const n = (await db().select({ id: schema.competitorDomains.id }).from(schema.competitorDomains).where(eq2(schema.competitorDomains.business, b))).length;
    if (!n) continue;
    const t = await createAutoTask({ refKey: `transparency:${b}:${ymd(now).slice(0, 7)}`, title: "Проверить домены конкурентов в Google Ads Transparency Center (Латвия): ссылки по каждому — «Конкуренты → Список»", dueAt: new Date(now.getTime() + 7 * 86_400_000), business: b });
    if (t) made.push(b);
  }
  return { tasks: made };
}
import { eq as eq2 } from "drizzle-orm";
