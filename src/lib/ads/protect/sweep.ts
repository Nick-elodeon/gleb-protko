/**
 * `ads.protect.sweep` (M4-3, F.1–F.3, F.8): every 15 minutes over the stored hourly / daily data, CRM leads and the site log — never an
 * API call. For each active campaign of each business: signs (signals.ts) → level (levels.ts) → effective mode → outcome:
 *   digest (type 1, daily) / notify (type 2) / propose («Решение» `ads.pause` for N h, nobody's silence pauses) / autopause (M3 executor,
 *   initiator `protect`, `revert_at` = N h, the return is M3-11's). A paused-by-protection campaign never overrides a person's wish
 *   (the executor refuses: «человек > стоп > защита»). At the end a heartbeat is written: the web process checks it (health.ts).
 * Pure decisions live in levels.ts / signals.ts; this file only gathers numbers and writes results.
 */
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import type { AdPlatform, AdsAlert, AdsObject, AlertEvidence, Business, SignalValue } from "@/lib/db/schema";
import { TZ, ymd } from "@/lib/time";
import { dayShift } from "@/lib/marketing/period";
import { adsCampaignDays } from "../repo";
import { localDay, localHour } from "../sync/shared";
import { computeSignals, type DayRow } from "./signals";
import { cheaperCuts, decideOutcome, effectiveMode, evaluateLevel, exemption, isBrandName, levelAbove, limitBlocker, lossEstimate, pacingAlerts, type Counts, type LeadTrust, type Level } from "./levels";
import { DATA_DELAY_H, LEAD_LAG_H, LEARNING_DAYS, type Thresholds } from "./thresholds";
import { hourlyRows, type HourRow } from "./hourly";
import { hitStats } from "./hits";
import { activeWhitelist, campaignSetting, loadProtection, modeOf, processLevel, trackingGreen14, type Protection } from "./settings";
import { writeKv } from "./kv";

const H = 3_600_000, DAY = 86_400_000;
const A = schema.adsAlerts;
export const HEARTBEAT_KEY = "ads.protect.heartbeat";
export type Heartbeat = { at: string; ok: boolean; error?: string; businesses: Partial<Record<Business, { campaigns: number; alerts: number; observe: number; stale?: number }>> };

const ACTIVE = (s: string | null) => ["ACTIVE", "ENABLED"].includes((s ?? "").toUpperCase());
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);

/** The last `n` complete hours of the cabinet (oldest first) as (date, hour, end) with the platform delay. */
export function completeHours(now: Date, tz: string, platform: AdPlatform, n: number): { date: string; hour: number; end: Date }[] {
  const top = Math.floor((now.getTime() - DATA_DELAY_H[platform] * H) / H) * H;
  const out = [];
  for (let i = n; i >= 1; i--) { const start = new Date(top - i * H); out.push({ date: localDay(tz, start), hour: localHour(tz, start), end: new Date(start.getTime() + H) }); }
  return out;
}

/** Hourly rows older than this (last sync) mean the cabinet / token / worker stopped delivering: nothing is concluded, the owner is told. */
export const STALE_HOURLY_MS = 3 * H;
export const WATCH_STALE = (at: Date) => `Наблюдаем: почасовые данные кабинета не обновлялись с ${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(at)} (кабинет, токен или фоновый обработчик) — выводов не делаем.`;

/**
 * The window of the verdict (M4 review «дозревание данных»): the last 24 hours that are complete AND matured — an hour counts only when it
 * ended at least the platform delay D before the LAST SYNC of the rows (a row written 20 minutes after its hour is not final yet), not
 * merely before «now». When the rows were last synced more than 3 h ago the data are stale.
 */
export function windowOf(hours: HourRow[], now: Date, tz: string, platform: AdPlatform): { asOf: Date; h24: { date: string; hour: number; end: Date }[]; lastSync: Date | null; stale: boolean } {
  const known = hours.filter((x) => x.syncedAt != null).map((x) => x.syncedAt!);
  const last = known.length ? Math.max(...known) : null;
  const asOf = last != null && last < now.getTime() ? new Date(last) : now;
  return { asOf, h24: completeHours(asOf, tz, platform, 24), lastSync: last != null ? new Date(last) : null, stale: last != null && now.getTime() - last > STALE_HOURLY_MS };
}

export type CampaignFacts = {
  obj: AdsObject; tz: string; dailyBudgetCents: number | null; learning: boolean;
  hours: HourRow[]; days: DayRow[]; invalidByDay: Map<string, number | null>;
  leads: { trust: LeadTrust; leads24: number; byDay: Map<string, number> };
};

/** Sum of a set of (date, hour) keys of the hourly rows. */
function sumHours(rows: HourRow[], keys: { date: string; hour: number }[]) {
  const set = new Set(keys.map((k) => `${k.date}T${k.hour}`));
  const r = { spend: 0, clicks: 0, impressions: 0, invalid: null as number | null, night: 0, n: 0 };
  for (const x of rows) {
    if (!set.has(`${x.date}T${x.hour}`)) continue;
    r.n++; r.spend += x.spendCents; r.clicks += x.clicks; r.impressions += x.impressions;
    if (x.invalidClicks != null) r.invalid = (r.invalid ?? 0) + x.invalidClicks;
    if (x.hour < 6) r.night += x.clicks;
  }
  return r;
}

/** Build every number the pure functions need for one campaign. */
export function campaignNumbers(f: CampaignFacts, now: Date, t: Thresholds) {
  const p = f.obj.platform;
  const win = windowOf(f.hours, now, f.tz, p);
  const h24 = win.h24;
  const w = h24.slice(-t.alarmWindowH);
  const s24 = sumHours(f.hours, h24), s6 = sumHours(f.hours, w);
  const lagged = h24.filter((k) => k.end.getTime() <= now.getTime() - LEAD_LAG_H * H);
  const sLag = sumHours(f.hours, lagged);
  const cutoff = h24[h24.length - 1];
  const today = cutoff.date;
  const dayKeys = h24.filter((k) => k.date === today);
  const sDay = sumHours(f.hours, dayKeys);
  // night share of the previous 13 days (outside the 24 h window)
  const inWin = new Set(h24.map((k) => `${k.date}T${k.hour}`));
  const base = f.hours.filter((x) => !inWin.has(`${x.date}T${x.hour}`));
  const baseClicks = base.reduce((a, x) => a + x.clicks, 0), baseNight = base.filter((x) => x.hour < 6).reduce((a, x) => a + x.clicks, 0);
  const hourly = f.hours.length > 0;
  // without hourly rows (protection data not synced yet): the cabinet day so far from the daily rows, no hourly signs
  const todayRow = f.days.find((d) => d.date === today);
  const history = f.days.filter((d) => d.date < today).map((d) => ({ ...d, invalidClicks: f.invalidByDay.get(d.date) ?? null, leads: f.leads.byDay.get(d.date) ?? 0 }));
  return {
    today, hourly, cutoffEnd: cutoff.end, dataKnown: (hourly && !win.stale) || (!hourly && !!todayRow), stale: hourly && win.stale, lastSync: win.lastSync,
    clicks24: hourly ? s24.clicks : todayRow?.clicks ?? 0, spend24: hourly ? s24.spend : todayRow?.spendCents ?? 0, impressions24: hourly ? s24.impressions : todayRow?.impressions ?? 0,
    night24: hourly ? s24.night : null, nightBase: hourly && baseClicks >= 50 ? baseNight / baseClicks : null, invalid24: hourly ? s24.invalid : null,
    spend6: hourly ? s6.spend : 0, clicks6: hourly ? s6.clicks : 0, spendLag: hourly ? sLag.spend : todayRow?.spendCents ?? 0,
    spendDay: hourly ? sDay.spend : todayRow?.spendCents ?? 0, hoursElapsed: hourly ? dayKeys.length : 0, // complete hours of the cabinet day: right on DST days too
    history, hours: h24.map((k) => { const x = f.hours.find((r) => r.date === k.date && r.hour === k.hour); return { label: `${String(k.hour).padStart(2, "0")}:00`, clicks: x?.clicks ?? 0, spendCents: x?.spendCents ?? 0 }; }),
  };
}

export type CampaignVerdict = { level: Level; signals: SignalValue[]; reasons: string[]; watch: string | null; evidence: AlertEvidence; loss: number; windowFrom: Date; windowTo: Date; dataUntil: Date; stale?: boolean };

/** Pure: facts → signs → level (+ evidence for the card). */
export function judgeCampaign(f: CampaignFacts, now: Date, t: Thresholds, cplTargetCents: number | null, hits: import("./signals").HitStats | null): CampaignVerdict {
  const n = campaignNumbers(f, now, t);
  const signals = computeSignals({
    platform: f.obj.platform, clicks24: n.clicks24, spend24Cents: n.spend24, impressions24: n.impressions24, nightClicks24: n.night24, nightShareBase: n.nightBase,
    spendDayCents: n.spendDay, hoursElapsed: n.hoursElapsed, dailyBudgetCents: f.dailyBudgetCents, history: n.history, leads24: f.leads.trust === "unknown" ? null : f.leads.leads24,
    invalid24: n.invalid24, outsideGeoClicks: hits?.outsideGeo ?? null, hits, active: ACTIVE(f.obj.status), dataKnown: n.dataKnown, t,
  });
  if (n.stale) {
    // stale rows: no sign, no level — «0 кликов / 0 показов» would only mean «нет данных» (a dead token must not look like a quiet day)
    const watch = WATCH_STALE(n.lastSync!);
    return {
      level: "observe", signals, reasons: [watch], watch, loss: 0, windowFrom: new Date(n.cutoffEnd.getTime() - 24 * H), windowTo: n.cutoffEnd, dataUntil: n.cutoffEnd, stale: true,
      evidence: { hours: n.hours, leads: f.leads.leads24, leadsScope: f.leads.trust, dataUntil: n.cutoffEnd.toISOString(), reasons: [watch], watch },
    };
  }
  const lv = evaluateLevel({ signals, clicksWindow: n.clicks24, spendWindowCents: n.spend6, spendDayCents: n.spendDay, spendForLeadsCents: n.spendLag, dailyBudgetCents: f.dailyBudgetCents, cplTargetCents, leads: f.leads.leads24, trust: f.leads.trust, t });
  const loss = lossEstimate({ spendWindowCents: n.spend6, windowH: t.alarmWindowH, hoursLeft: Math.max(0, 24 - n.hoursElapsed), dailyBudgetCents: f.dailyBudgetCents, spendDayCents: n.spendDay });
  const dataUntil = n.cutoffEnd;
  return {
    level: lv.level, signals, reasons: lv.reasons, watch: lv.watch, loss, windowFrom: new Date(dataUntil.getTime() - 24 * H), windowTo: dataUntil, dataUntil,
    evidence: {
      hours: n.hours, leads: f.leads.leads24, leadsScope: f.leads.trust, spendDayCents: n.spendDay, spend6hCents: n.spend6, dailyBudgetCents: f.dailyBudgetCents, cplTargetCents, k: t.k,
      dataUntil: dataUntil.toISOString(), reasons: lv.reasons, watch: lv.watch,
    },
  };
}

// ------------------------------------------------------------------ data

async function crmLeads(business: Business, from: Date, campaignNames: string[] | null): Promise<{ total: number; byDay: Map<string, number> }> {
  const D = schema.deals;
  const day = sql<string>`((${D.createdAt}) at time zone 'Europe/Riga')::date::text`;
  const names = campaignNames?.map(norm).filter(Boolean) ?? null;
  if (names && !names.length) return { total: 0, byDay: new Map() };
  const rows = await db().select({ day, n: sql<number>`count(*)::int` }).from(D)
    .where(and(eq(D.business, business), gte(D.createdAt, from), names ? sql`lower(trim(${D.campaign})) in (${sql.join(names.map((x) => sql`${x}`), sql`, `)})` : sql`true`)).groupBy(day);
  return { total: rows.reduce((a, r) => a + r.n, 0), byDay: new Map(rows.map((r) => [r.day, r.n])) };
}

async function dailyBudget(obj: AdsObject): Promise<number | null> {
  if (obj.budgetDailyCents != null && obj.budgetResource !== "adset") return obj.budgetDailyCents;
  const O = schema.adsObjects;
  const [r] = await db().select({ s: sql<number | null>`sum(${O.budgetDailyCents})::int` }).from(O)
    .where(and(eq(O.platform, obj.platform), eq(O.campaignExternalId, obj.externalId), sql`${O.level} in ('adset','ad_group')`, isNull(O.removedAt), sql`upper(coalesce(${O.status},'')) in ('ACTIVE','ENABLED')`));
  return r?.s ?? obj.budgetDailyCents ?? null;
}

async function inLearning(obj: AdsObject, now: Date): Promise<boolean> {
  if (obj.platform === "google") return (obj.effectiveStatus ?? "").toUpperCase().includes("LEARNING") || now.getTime() - obj.firstSeenAt.getTime() < LEARNING_DAYS * DAY;
  if (obj.learningState === "learning") return true;
  const O = schema.adsObjects;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(O).where(and(eq(O.platform, "meta"), eq(O.campaignExternalId, obj.externalId), eq(O.level, "adset"), eq(O.learningState, "learning"), isNull(O.removedAt)));
  return (r?.n ?? 0) > 0;
}

async function autopauseCounts(business: Business, platform: AdPlatform, campaignId: string, now: Date): Promise<Counts> {
  const X = schema.adsActions;
  const base = and(eq(X.initiator, "protect"), eq(X.kind, "pause"), inArray(X.status, ["sent", "ok", "unknown", "reverted"]));
  const cnt = async (extra: ReturnType<typeof and>, since: Date) => (await db().select({ n: sql<number>`count(*)::int` }).from(X).where(and(base, extra, gte(X.createdAt, since))))[0]?.n ?? 0;
  const camp = and(eq(X.platform, platform), eq(X.campaignExternalId, campaignId));
  return { campaignDay: await cnt(camp, new Date(now.getTime() - DAY)), campaignWeek: await cnt(camp, new Date(now.getTime() - 7 * DAY)), businessDay: await cnt(eq(X.business, business), new Date(now.getTime() - DAY)) };
}

export type SweepResult = { ok: boolean; businesses: Partial<Record<Business, { campaigns: number; alerts: number; observe: number; actions: number; stale: number }>>; error?: string };

export async function runProtectSweep(now = new Date(), only?: Business[]): Promise<SweepResult> {
  const out: SweepResult = { ok: true, businesses: {} };
  const hb: Heartbeat = { at: now.toISOString(), ok: true, businesses: {} };
  try {
    for (const b of only ?? (["polar", "homestory"] as Business[])) {
      const r = await sweepBusiness(b, now);
      out.businesses[b] = r;
      hb.businesses[b] = { campaigns: r.campaigns, alerts: r.alerts, observe: r.observe, stale: r.stale };
    }
    const { remindProposals } = await import("./notify");
    await remindProposals(now).catch((e) => console.error("[protect] remind", (e as Error).message));
  } catch (e) {
    out.ok = false; out.error = (e as Error).message.slice(0, 300);
    hb.ok = false; hb.error = out.error;
  }
  await writeKv(HEARTBEAT_KEY, hb, now);
  return out;
}

export async function sweepBusiness(business: Business, now: Date): Promise<{ campaigns: number; alerts: number; observe: number; actions: number; stale: number }> {
  const prot = await loadProtection(business, now);
  const res = { campaigns: 0, alerts: 0, observe: 0, actions: 0, stale: 0 };
  if (prot.biz.mode === "off") return res;
  const O = schema.adsObjects;
  const camps = (await db().select().from(O).where(and(eq(O.business, business), eq(O.level, "campaign"), isNull(O.removedAt)))).filter((c) => ACTIVE(c.status));
  res.campaigns = camps.length;
  const today = ymd(now);
  const { resolveTargets } = await import("@/lib/marketing/targets");
  const targets = await resolveTargets(business, today);
  const cpl = targets.values.cplCents ?? targets.values.costPerResultCents ?? null;
  const { trackingHealth } = await import("@/lib/tracking/health");
  const greenNow = (await trackingHealth(business, dayShift(today, -13), today)).level === "green";
  const green14 = greenNow ? await trackingGreen14(business, today) : false;
  const confirmations = await db().select().from(schema.marketingTrackingConfirmations).where(and(eq(schema.marketingTrackingConfirmations.business, business), eq(schema.marketingTrackingConfirmations.confirmed, true)));
  const confirmed = new Set(confirmations.map((c) => `${c.platform}:${c.campaignId}`));
  const D = schema.deals;
  const lead = await db().select({ campaign: D.campaign }).from(D).where(and(eq(D.business, business), eq(D.source, "meta_lead"), gte(D.createdAt, new Date(now.getTime() - 90 * DAY))));
  const deterministic = new Set(lead.map((l) => norm(l.campaign)));
  const wl = activeWhitelist(await db().select().from(schema.adsWhitelists).where(eq(schema.adsWhitelists.business, business)), now);
  const pauseLevel = await processLevel("ads.protect.pause");
  const daily = await adsCampaignDays({ biz: [business], unassigned: false }, dayShift(today, -31), today);
  const accounts = await db().select().from(schema.adAccounts);
  for (const platform of ["meta", "google"] as const) {
    const list = camps.filter((c) => c.platform === platform);
    if (!list.length) continue;
    const hours = await hourlyRows(platform, list.map((c) => c.externalId), dayShift(today, -15));
    const S = schema.adsStatsDaily;
    const inv = platform === "google" ? await db().select({ c: S.campaignExternalId, d: sql<string>`${S.date}::text`, n: S.invalidClicks }).from(S)
      .where(and(eq(S.platform, "google"), eq(S.level, "campaign"), inArray(S.campaignExternalId, list.map((c) => c.externalId)), gte(S.date, dayShift(today, -31)))) : [];
    for (const obj of list) {
      const tz = accounts.find((a) => a.platform === platform && a.externalId === obj.accountId)?.timezone ?? TZ;
      // «0 заявок» (M0-10 / P0-3): believed for confirmed / deterministic campaigns or a green business; counted by campaign only after 14 green days
      const allowed = confirmed.has(`${platform}:${obj.externalId}`) || deterministic.has(norm(obj.name)) || greenNow;
      const trust: LeadTrust = !allowed ? "unknown" : green14 ? "campaign" : "business";
      const lf = await crmLeads(business, dayStart(dayShift(today, -31)), trust === "campaign" ? [obj.name, obj.externalId] : null);
      // leads from the START of the spend window (M4 review): the window lags the platform delay, and a lead that came from a click of its
      // first hours must count — counting only the last 24 h from «now» made «0 заявок» out of an ordinary lead
      const win = windowOf(hours.get(obj.externalId) ?? [], now, tz, platform);
      const leadsFrom = new Date(Math.min(now.getTime() - DAY, win.h24[0].end.getTime() - H));
      const l24 = await crmLeads(business, leadsFrom, trust === "campaign" ? [obj.name, obj.externalId] : null);
      const facts: CampaignFacts = {
        obj, tz, dailyBudgetCents: await dailyBudget(obj), learning: await inLearning(obj, now), hours: hours.get(obj.externalId) ?? [],
        days: daily.filter((d) => d.platform === platform && d.campaignId === obj.externalId).map((d) => ({ date: d.date, spendCents: d.spendCents, clicks: d.clicks, impressions: d.impressions, invalidClicks: null, leads: 0 })),
        invalidByDay: new Map(inv.filter((x) => x.c === obj.externalId).map((x) => [x.d, x.n])),
        leads: { trust, leads24: l24.total, byDay: lf.byDay },
      };
      // the site log from the START of the cabinet window (S7 compares API clicks with visits; visits after the window only lower the gap)
      const hits24 = await hitStats(business, platform, leadsFrom, now, list.length > 1 ? obj.name : null);
      const v = judgeCampaign(facts, now, prot.thresholds, cpl, hits24);
      if (v.stale) res.stale++;
      if (v.level === "observe" || v.level === "none") { res.observe++; continue; }
      const acted = await recordAndAct(business, obj, facts, v, prot, { pauseLevel, green14, wl, now });
      res.alerts++; if (acted) res.actions++;
    }
  }
  await pacingSweep(business, now, targets.values.monthlyBudgetCents, daily).catch((e) => console.error("[protect] pacing", (e as Error).message));
  return res;
}

async function recordAndAct(business: Business, obj: AdsObject, facts: CampaignFacts, v: CampaignVerdict, prot: Protection, ctx: { pauseLevel: number; green14: boolean; wl: ReturnType<typeof activeWhitelist>; now: Date }): Promise<boolean> {
  const { now } = ctx;
  const level = v.level as Exclude<Level, "observe" | "none">;
  const kind = v.signals.some((s) => s.code === "S10" && s.on) && level === "attention" && !v.signals.some((s) => s.on && s.code !== "S10") ? "delivery" : "fraud";
  const em = effectiveMode({ mode: modeOf(prot, obj.platform, obj.externalId), processLevel: ctx.pauseLevel, calibrating: prot.calibrating, trackingGreen14: ctx.green14 });
  const ex = exemption({ learning: facts.learning, brand: isBrandName(obj.name) || obj.flags?.brand === true, doNotTouch: obj.flags?.doNotTouch === true, whitelistedPeriod: ctx.wl.period ? (ctx.wl.period.note || ctx.wl.period.value) : null, whitelistedCampaign: ctx.wl.campaigns.has(obj.externalId) });
  const counts = await autopauseCounts(business, obj.platform, obj.externalId, now);
  const cs = campaignSetting(prot, obj.platform, obj.externalId);
  const limits = { maxPerDay: Math.min(1, prot.biz.maxPerDay), maxPerWeek: Math.min(3, prot.biz.maxPerWeek), maxPerBusinessDay: Math.min(2, prot.biz.maxPerBusinessDay) };
  const dec = decideOutcome({ level, mode: em.mode, exempt: ex, limit: limitBlocker(counts, limits) });
  const evidence: AlertEvidence = { ...v.evidence, exempt: ex?.reason ?? dec.note ?? em.why ?? null, reasons: [...v.reasons, ...(level !== "attention" ? cheaperCuts({ platform: obj.platform, signals: v.signals, pmax: obj.flags?.pmax === true }).map((c) => `Можно: ${c}`) : [])] };
  const dedupeKey = `${business}:${obj.platform}:${obj.externalId}:${v.dataUntil.toISOString().slice(0, 10)}`;
  const [ex0] = await db().select().from(A).where(eq(A.dedupeKey, dedupeKey));
  let alert: AdsAlert;
  if (ex0) {
    const up = levelAbove(level, ex0.level);
    const [row] = await db().update(A).set({ signals: v.signals, evidence, windowFrom: v.windowFrom, windowTo: v.windowTo, lossEstimateCents: v.loss, updatedAt: now, objectName: obj.name, ...(up ? { level, mode: em.mode, outcome: dec.outcome, calibrating: prot.calibrating } : {}) }).where(eq(A.id, ex0.id)).returning();
    alert = row;
    if (!up || ex0.status !== "open" || (ex0.snoozedUntil && ex0.snoozedUntil > now)) return false;
  } else {
    // a campaign ignored / whitelisted for 24 h by a person: written, not re-notified
    const [ign] = await db().select().from(A).where(and(eq(A.platform, obj.platform), eq(A.objectExternalId, obj.externalId), sql`${A.snoozedUntil} > ${now.toISOString()}::timestamptz`)).limit(1);
    const [row] = await db().insert(A).values({
      business, platform: obj.platform, accountId: obj.accountId, objectExternalId: obj.externalId, objectName: obj.name, kind, level, signals: v.signals, evidence,
      windowFrom: v.windowFrom, windowTo: v.windowTo, mode: em.mode, outcome: dec.outcome, calibrating: prot.calibrating, lossEstimateCents: v.loss, dedupeKey,
      status: ign ? "ignored" : "open", snoozedUntil: ign?.snoozedUntil ?? null, createdAt: now, updatedAt: now,
    }).onConflictDoNothing().returning();
    if (!row) return false;
    alert = row;
    if (ign) return false;
  }
  let acted = false;
  if (dec.outcome === "autopause") {
    const { autopause } = await import("./actions");
    const r = await autopause(alert, obj, cs?.autopauseHours ?? prot.biz.autopauseHours, now);
    alert = r.alert; acted = r.ok;
  } else if (dec.outcome === "propose") {
    const { proposePause } = await import("./actions");
    alert = await proposePause(alert, obj, cs?.autopauseHours ?? prot.biz.autopauseHours, now);
    acted = !!alert.approvalId;
  }
  if (level !== "attention" && !prot.calibrating) {
    const { afterAlarm } = await import("./ipx");
    await afterAlarm(alert, obj, now).catch((e) => console.error("[protect] ip", (e as Error).message));
  }
  const { notifyAlert } = await import("./notify");
  await notifyAlert(alert, now).catch((e) => console.error("[protect] notify", (e as Error).message));
  await db().update(A).set({ notifiedAt: now, notifiedLevel: alert.level }).where(eq(A.id, alert.id));
  return acted;
}

/** G5 / G6 / B1 / B3 / B4 of the month (`10` §2.8): attention lines of the business, one per code and day. */
async function pacingSweep(business: Business, now: Date, budgetCents: number | null, daily: { date: string; spendCents: number }[]) {
  if (!budgetCents) return;
  const today = ymd(now);
  const month = today.slice(0, 7);
  const { pacing, monthDays } = await import("@/lib/marketing/pacing");
  const days = monthDays(month);
  const yesterday = dayShift(today, -1);
  const sum = (from: string, to: string) => daily.filter((d) => d.date >= from && d.date <= to).reduce((a, d) => a + d.spendCents, 0);
  const spent = sum(`${month}-01`, yesterday);
  const p = pacing({ month, today, budgetCents, spentCents: spent });
  if (p.status === "no_data") return;
  const perDay = budgetCents / days.length;
  const list = pacingAlerts({
    budgetCents, spentToDateCents: spent, planToDateCents: p.planToDateCents ?? 0, last3Cents: sum(dayShift(today, -3), yesterday), plan3Cents: Math.round(perDay * 3),
    runRate7Cents: Math.round(sum(dayShift(today, -7), yesterday) / 7), daysLeft: days.length - p.elapsedDays, dayOfMonth: Number(today.slice(8, 10)), daysInMonth: days.length,
  });
  for (const pa of list) {
    const dedupeKey = `${business}:pacing:${pa.code}:${today}`;
    const [row] = await db().insert(A).values({
      business, platform: "meta", objectExternalId: `pacing:${pa.code}`, objectName: `Бюджет месяца (${pa.code})`, kind: "pacing", level: "attention", signals: [],
      evidence: { pacing: [{ code: pa.code, text: pa.text }], reasons: [pa.text] }, windowFrom: dayStart(`${month}-01`), windowTo: now, mode: "alert", outcome: "digest", dedupeKey, createdAt: now, updatedAt: now,
    }).onConflictDoNothing().returning();
    if (row) { const { sendAttentionDigest } = await import("./notify"); await sendAttentionDigest(business, now).catch(() => undefined); }
  }
}

/** For the screen and tests: when did the protection last finish a round? */
export async function lastHeartbeat(): Promise<Heartbeat | null> {
  const { readKv } = await import("./kv");
  return readKv<Heartbeat>(HEARTBEAT_KEY);
}

