/** Shared parts of the Meta sync (M1-2): object bookkeeping, idempotent stats upserts, the usage log, cabinet-local dates. */
import { and, eq, gte, inArray, lte, notInArray, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import type { AdAccount, Business } from "@/lib/db/schema";
import { loadBindingContext, resolveBusiness, type BindingContext } from "../binding";
import { parseCampaignName } from "../naming";
import type { ProviderBreakdown, ProviderObject, ProviderStat } from "../providers/types";

export const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The calendar day in the time zone of the cabinet (Meta reports days in it; the «day» of a budget resets there too). */
export function localDay(tz: string, now: Date = new Date()): string {
  try { return formatInTimeZone(now, tz, "yyyy-MM-dd"); } catch { return formatInTimeZone(now, "Europe/Riga", "yyyy-MM-dd"); }
}
export function localHour(tz: string, now: Date = new Date()): number {
  try { return Number(formatInTimeZone(now, tz, "H")); } catch { return Number(formatInTimeZone(now, "Europe/Riga", "H")); }
}

const chunks = <T>(a: T[], n = 400): T[][] => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

/** Business of a campaign for new rows: from `ads_objects` (resolved at the structure sync), else by the rules and the name. */
export async function campaignBusinessMap(account: AdAccount, ctx: BindingContext, extra: { id: string; name?: string }[] = []): Promise<Map<string, Business | null>> {
  const rows = await db().select({ id: schema.adsObjects.externalId, business: schema.adsObjects.business }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, account.platform), eq(schema.adsObjects.level, "campaign"), eq(schema.adsObjects.accountId, account.externalId)));
  const m = new Map<string, Business | null>(rows.map((r) => [r.id, r.business]));
  for (const e of extra) if (!m.has(e.id)) m.set(e.id, resolveBusiness({ externalId: e.id, name: e.name ?? "" }, ctx.rules, account.defaultBusiness).business);
  return m;
}

/** Structure upsert: status, budgets, fingerprint, parsed name; business by the binding rules; absent objects get `removed_at`. */
export async function upsertObjects(account: AdAccount, objs: ProviderObject[], ctx?: BindingContext): Promise<{ upserted: number; removed: number }> {
  const bc = ctx ?? (await loadBindingContext());
  const campaignName = new Map(objs.filter((o) => o.level === "campaign").map((o) => [o.externalId, o.name]));
  const now = new Date();
  let upserted = 0;
  for (const part of chunks(objs, 300)) {
    const rows = part.map((o) => {
      const r = resolveBusiness({ externalId: o.campaignExternalId, name: campaignName.get(o.campaignExternalId) ?? "" }, bc.rules, account.defaultBusiness);
      const n = parseCampaignName(campaignName.get(o.campaignExternalId) ?? o.name);
      return {
        platform: account.platform, accountId: account.externalId, level: o.level, externalId: o.externalId, parentExternalId: o.parentExternalId, campaignExternalId: o.campaignExternalId,
        business: r.business, bindingSource: r.source, name: o.name, status: o.status, effectiveStatus: o.effectiveStatus, objective: o.objective, bidStrategy: o.bidStrategy,
        budgetDailyCents: o.budgetDailyCents, budgetLifetimeCents: o.budgetLifetimeCents, budgetResource: o.budgetResource, learningState: o.learningState,
        lang: n.lang, intent: n.goal, namingOk: n.namingOk, creative: o.creative, fingerprint: o.fingerprint, flags: o.flags, syncedAt: now, removedAt: null,
        keywordText: o.keywordText ?? null, matchType: o.matchType ?? null, budgetShared: o.budgetShared ?? false,
      };
    });
    if (!rows.length) continue;
    const t = schema.adsObjects;
    await db().insert(t).values(rows).onConflictDoUpdate({
      target: [t.platform, t.externalId, t.level],
      // `business` and `binding_source` are NOT updated: only a re-binding (binding.ts) changes who owns an existing object
      set: {
        parentExternalId: sql`excluded.parent_external_id`, campaignExternalId: sql`excluded.campaign_external_id`, name: sql`excluded.name`, status: sql`excluded.status`,
        effectiveStatus: sql`excluded.effective_status`, objective: sql`excluded.objective`, bidStrategy: sql`excluded.bid_strategy`, budgetDailyCents: sql`excluded.budget_daily_cents`,
        budgetLifetimeCents: sql`excluded.budget_lifetime_cents`, budgetResource: sql`excluded.budget_resource`, learningState: sql`excluded.learning_state`, lang: sql`excluded.lang`,
        intent: sql`excluded.intent`, namingOk: sql`excluded.naming_ok`, creative: sql`excluded.creative`, fingerprint: sql`excluded.fingerprint`,
        // M3-13: the owner's «тест» mark (and «не трогать») live in `flags` but are ours, not the platform's: a re-sync keeps them
        flags: sql`excluded.flags || jsonb_strip_nulls(jsonb_build_object('test', ${t.flags}->'test', 'doNotTouch', ${t.flags}->'doNotTouch'))`,
        syncedAt: sql`excluded.synced_at`, removedAt: sql`null`, keywordText: sql`excluded.keyword_text`, matchType: sql`excluded.match_type`, budgetShared: sql`excluded.budget_shared`,
      },
    });
    upserted += rows.length;
  }
  // objects of this cabinet that the full pass no longer lists
  const seen = objs.map((o) => o.externalId);
  const gone = await db().update(schema.adsObjects).set({ removedAt: now })
    .where(and(eq(schema.adsObjects.platform, account.platform), eq(schema.adsObjects.accountId, account.externalId), sql`${schema.adsObjects.removedAt} is null`,
      // every level of the platform: a pass is complete, a level whose query returned nothing is gone (Google: PMax has no ad groups)
      inArray(schema.adsObjects.level, account.platform === "google" ? ["campaign", "ad_group", "ad", "keyword", "asset_group"] : ["campaign", "adset", "ad"]),
      seen.length ? notInArray(schema.adsObjects.externalId, seen) : sql`true`)).returning({ id: schema.adsObjects.id });
  return { upserted, removed: gone.length };
}

/** Insights name objects the structure pass has not listed (archived, deleted): a placeholder keeps the names in the view. */
export async function ensureObjectsFor(account: AdAccount, stats: ProviderStat[], ctx: BindingContext): Promise<void> {
  const camp = new Map<string, string>(), sets = new Map<string, { name: string; campaign: string }>(), ads = new Map<string, { name: string; adset: string | null; campaign: string }>();
  for (const s of stats) {
    if (s.names?.campaign) camp.set(s.campaignExternalId, s.names.campaign);
    else if (!camp.has(s.campaignExternalId)) camp.set(s.campaignExternalId, "");
    if (s.level === "ad") {
      if (s.adsetExternalId) sets.set(s.adsetExternalId, { name: s.names?.adset ?? "", campaign: s.campaignExternalId });
      ads.set(s.objectExternalId, { name: s.names?.ad ?? "", adset: s.adsetExternalId ?? null, campaign: s.campaignExternalId });
    }
  }
  const rows: (typeof schema.adsObjects.$inferInsert)[] = [];
  const mk = (level: "campaign" | "adset" | "ad", externalId: string, name: string, parent: string | null, campaign: string) => {
    const cname = camp.get(campaign) ?? "";
    const r = resolveBusiness({ externalId: campaign, name: cname }, ctx.rules, account.defaultBusiness);
    const n = parseCampaignName(cname);
    rows.push({ platform: "meta", accountId: account.externalId, level, externalId, parentExternalId: parent, campaignExternalId: campaign, business: r.business, bindingSource: r.source, name, lang: n.lang, intent: n.goal, namingOk: n.namingOk });
  };
  for (const [id, name] of camp) mk("campaign", id, name, null, id);
  for (const [id, v] of sets) mk("adset", id, v.name, v.campaign, v.campaign);
  for (const [id, v] of ads) mk("ad", id, v.name, v.adset, v.campaign);
  const t = schema.adsObjects;
  for (const part of chunks(rows, 300)) if (part.length) {
    // a known object keeps everything; only an empty name is filled
    await db().insert(t).values(part).onConflictDoUpdate({ target: [t.platform, t.externalId, t.level], set: { name: sql`case when ${t.name} = '' then excluded.name else ${t.name} end` } });
  }
}

export async function upsertStats(account: AdAccount, stats: ProviderStat[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsStatsDaily;
  let n = 0;
  for (const part of chunks(stats, 300)) {
    const rows = part.map((s) => ({
      platform: "meta" as const, accountId: account.externalId, level: s.level, objectExternalId: s.objectExternalId, campaignExternalId: s.campaignExternalId,
      business: business.get(s.campaignExternalId) ?? null, date: s.date, source: "api" as const, spendCents: s.level === "campaign" ? 0 : s.spendCents, currency: s.currency,
      impressions: s.level === "campaign" ? 0 : s.impressions, reach: s.reach, frequency: s.frequency, clicks: s.level === "campaign" ? 0 : s.clicks, linkClicks: s.level === "campaign" ? 0 : s.linkClicks,
      platformResults: s.leads + s.messages, leads: s.leads, messages: s.messages, purchases: s.purchases, purchaseValueCents: s.purchaseValueCents,
      video3s: s.video3s, videoThruplay: s.videoThruplay, videoP25: s.videoP25, videoP50: s.videoP50, videoP75: s.videoP75, videoP100: s.videoP100,
      qualityRanking: s.qualityRanking, engagementRanking: s.engagementRanking, conversionRanking: s.conversionRanking, actions: s.actions, syncedAt: now,
    }));
    if (!rows.length) continue;
    await db().insert(t).values(rows).onConflictDoUpdate({
      target: [t.platform, t.level, t.objectExternalId, t.date, t.source],
      // `business` is deliberately absent: a re-sync (even of a closed month) never re-labels history
      set: {
        campaignExternalId: sql`excluded.campaign_external_id`, spendCents: sql`excluded.spend_cents`, currency: sql`excluded.currency`, impressions: sql`excluded.impressions`, reach: sql`excluded.reach`,
        frequency: sql`excluded.frequency`, clicks: sql`excluded.clicks`, linkClicks: sql`excluded.link_clicks`, platformResults: sql`excluded.platform_results`, leads: sql`excluded.leads`,
        messages: sql`excluded.messages`, purchases: sql`excluded.purchases`, purchaseValueCents: sql`excluded.purchase_value_cents`, video3s: sql`excluded.video_3s`,
        videoThruplay: sql`excluded.video_thruplay`, videoP25: sql`excluded.video_p25`, videoP50: sql`excluded.video_p50`, videoP75: sql`excluded.video_p75`, videoP100: sql`excluded.video_p100`,
        qualityRanking: sql`excluded.quality_ranking`, engagementRanking: sql`excluded.engagement_ranking`, conversionRanking: sql`excluded.conversion_ranking`, actions: sql`excluded.actions`,
        syncedAt: sql`excluded.synced_at`,
      },
    });
    n += rows.length;
  }
  return n;
}

/** After a COMPLETE pass of a window: API rows of the cabinet that Meta no longer returns for it (value became zero) are removed. Closed months stay. */
export async function pruneStats(account: AdAccount, from: string, to: string, stats: ProviderStat[], closed: string[]): Promise<number> {
  const t = schema.adsStatsDaily;
  const keep = new Set(stats.map((s) => `${s.level}|${s.objectExternalId}|${s.date}`));
  const existing = await db().select({ id: t.id, level: t.level, obj: t.objectExternalId, date: t.date }).from(t)
    .where(and(eq(t.platform, "meta"), eq(t.accountId, account.externalId), eq(t.source, "api"), gte(t.date, from), lte(t.date, to)));
  const drop = existing.filter((r) => !keep.has(`${r.level}|${r.obj}|${r.date}`) && !closed.includes(String(r.date).slice(0, 7))).map((r) => r.id);
  for (const part of chunks(drop, 500)) if (part.length) await db().delete(t).where(inArray(t.id, part));
  return drop.length;
}

export async function upsertBreakdowns(account: AdAccount, rows: ProviderBreakdown[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsBreakdownsDaily;
  let n = 0;
  for (const part of chunks(rows, 400)) {
    const vals = part.map((r) => ({
      platform: "meta" as const, accountId: account.externalId, level: "campaign" as const, objectExternalId: r.objectExternalId, campaignExternalId: r.campaignExternalId,
      business: business.get(r.campaignExternalId) ?? null, date: r.date, dimension: r.dimension, value: r.value, currency: r.currency, spendCents: r.spendCents,
      impressions: r.impressions, reach: r.reach, clicks: r.clicks, leads: r.leads, syncedAt: now,
    }));
    if (!vals.length) continue;
    await db().insert(t).values(vals).onConflictDoUpdate({
      target: [t.platform, t.level, t.objectExternalId, t.date, t.dimension, t.value],
      set: { currency: sql`excluded.currency`, spendCents: sql`excluded.spend_cents`, impressions: sql`excluded.impressions`, reach: sql`excluded.reach`, clicks: sql`excluded.clicks`, leads: sql`excluded.leads`, syncedAt: sql`excluded.synced_at` },
    });
    n += vals.length;
  }
  return n;
}

/** Usage log: calls, errors and the highest BUC load of the day per cabinet. */
export async function recordUsage(account: Pick<AdAccount, "externalId"> & { platform?: AdAccount["platform"] }, u: { ops: number; errors: number; maxPct: number }, day = new Date().toISOString().slice(0, 10)): Promise<void> {
  if (!u.ops && !u.errors) return;
  const t = schema.adsApiUsage;
  await db().insert(t).values({ platform: account.platform ?? "meta", accountId: account.externalId, date: day, ops: u.ops, errors: u.errors, throttlePctMax: u.maxPct })
    .onConflictDoUpdate({ target: [t.platform, t.accountId, t.date], set: { ops: sql`${t.ops} + ${u.ops}`, errors: sql`${t.errors} + ${u.errors}`, throttlePctMax: sql`greatest(${t.throttlePctMax}, ${u.maxPct})` } });
}
