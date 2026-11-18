/**
 * Calibration (M4-3 приёмка, M0-10 «пороги подтверждены на истории 90 дней»): «сколько бы сработало» — the same pure signs and levels
 * replayed day by day over the stored daily data (`ads_daily_v`, Google `hour` breakdowns, invalid clicks) and CRM leads. Approximations
 * are said out loud: the daily granularity (the 6-hour window is a quarter of the day), today's daily budget for the past, no site log.
 * And the weekly report `ads.protect.report`: accuracy by the people's labels, money estimated as saved, and — after calibration —
 * PROPOSALS of thresholds (D-27: the panel never raises a level or loosens a threshold by itself).
 */
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, SignalCode } from "@/lib/db/schema";
import { ymd } from "@/lib/time";
import { dayShift } from "@/lib/marketing/period";
import { fmtMoney } from "@/lib/money";
import { adsCampaignDays } from "../repo";
import { computeSignals, type DayRow } from "./signals";
import { DEFAULT_LIMITS, effectiveMode, evaluateLevel, isBrandName, type LeadTrust } from "./levels";
import type { ProtectMode } from "@/lib/db/schema";
import { DEFAULT_THRESHOLDS, type Thresholds } from "./thresholds";

export type ReplayDay = DayRow & { nightClicks: number | null; invalid: number | null };
export type ReplayEvent = { date: string; campaignId: string; campaign: string; level: "attention" | "alarm" | "autopause"; signs: SignalCode[] };
/**
 * `acted` (M4 review: the report must not read as «would have been paused N times»): what the CURRENT settings would have DONE with those
 * levels — the effective mode of each campaign (calibration, process level, green tracking), brand / «не трогать» / whitelisted campaigns,
 * and the limits (≤ 1 a day and ≤ 3 a week per campaign, ≤ 2 a day per business). `counts` stay the raw levels.
 */
export type ReplayActed = { paused: number; proposed: number; notified: number; exempt: number; limited: number };
export type ReplayResult = { from: string; to: string; campaigns: number; days: number; counts: { attention: number; alarm: number; autopause: number; observe: number }; acted: ReplayActed; events: ReplayEvent[]; notes: string[] };

/** Pure: what the current modes would have done with replayed alarm / autopause levels (limits as in levels.ts). */
export function replayActions(events: ReplayEvent[], o: { modeOf: (campaignId: string) => ProtectMode; exempt: (campaignId: string) => boolean }): ReplayActed {
  const acted: ReplayActed = { paused: 0, proposed: 0, notified: 0, exempt: 0, limited: 0 };
  const pausesBy = new Map<string, string[]>(), bizDay = new Map<string, number>();
  for (const e of [...events].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (e.level === "attention") continue;
    const mode = o.modeOf(e.campaignId);
    if (mode === "off") continue;
    if (o.exempt(e.campaignId)) { acted.exempt++; acted.notified++; continue; }
    if (e.level === "alarm") { if (mode === "propose" || mode === "auto") acted.proposed++; else acted.notified++; continue; }
    if (mode === "propose") { acted.proposed++; continue; }
    if (mode !== "auto") { acted.notified++; continue; }
    const prev = pausesBy.get(e.campaignId) ?? [];
    const week = prev.filter((d) => d > dayShift(e.date, -7)).length;
    const sameDay = prev.includes(e.date);
    if (sameDay || week >= DEFAULT_LIMITS.maxPerWeek || (bizDay.get(e.date) ?? 0) >= DEFAULT_LIMITS.maxPerBusinessDay) { acted.limited++; acted.proposed++; continue; }
    prev.push(e.date); pausesBy.set(e.campaignId, prev); bizDay.set(e.date, (bizDay.get(e.date) ?? 0) + 1);
    acted.paused++;
  }
  return acted;
}

/** Pure: one campaign, its daily rows (oldest first), replay the last `days` of them. */
export function replayCampaign(o: { platform: "meta" | "google"; campaignId: string; name: string; rows: ReplayDay[]; days: number; dailyBudgetCents: number | null; cplTargetCents: number | null; trust: LeadTrust; t?: Thresholds }): { events: ReplayEvent[]; observe: number } {
  const t = o.t ?? DEFAULT_THRESHOLDS;
  const events: ReplayEvent[] = [];
  let observe = 0;
  const start = Math.max(0, o.rows.length - o.days);
  for (let i = start; i < o.rows.length; i++) {
    const d = o.rows[i];
    const hist = o.rows.slice(Math.max(0, i - 30), i);
    const base = hist.slice(-14).filter((h) => h.nightClicks != null);
    const bClicks = base.reduce((a, h) => a + h.clicks, 0), bNight = base.reduce((a, h) => a + (h.nightClicks ?? 0), 0);
    const signals = computeSignals({
      platform: o.platform, clicks24: d.clicks, spend24Cents: d.spendCents, impressions24: d.impressions, nightClicks24: d.nightClicks, nightShareBase: bClicks >= 50 ? bNight / bClicks : null,
      spendDayCents: d.spendCents, hoursElapsed: 24, dailyBudgetCents: o.dailyBudgetCents, history: hist.map((h) => ({ ...h, invalidClicks: h.invalid })), leads24: o.trust === "unknown" ? null : d.leads,
      invalid24: d.invalid, outsideGeoClicks: null, hits: null, active: d.impressions > 0, dataKnown: true, t, // history has no status: a zero day may be a paused day, S10 is not replayed
    });
    const lv = evaluateLevel({ signals, clicksWindow: d.clicks, spendWindowCents: Math.round(d.spendCents / 4), spendDayCents: d.spendCents, spendForLeadsCents: d.spendCents, dailyBudgetCents: o.dailyBudgetCents, cplTargetCents: o.cplTargetCents, leads: d.leads, trust: o.trust, t });
    if (lv.level === "observe" || lv.level === "none") { observe++; continue; }
    events.push({ date: d.date, campaignId: o.campaignId, campaign: o.name, level: lv.level, signs: signals.filter((s) => s.on).map((s) => s.code) });
  }
  return { events, observe };
}

export async function replayHistory(business: Business, days = 90, now = new Date()): Promise<ReplayResult> {
  const today = ymd(now);
  const to = dayShift(today, -1), from = dayShift(to, -(days - 1)), dataFrom = dayShift(from, -30);
  const { loadProtection } = await import("./settings");
  const { resolveTargets } = await import("@/lib/marketing/targets");
  const { trackingHealth } = await import("@/lib/tracking/health");
  const prot = await loadProtection(business, now);
  const targets = await resolveTargets(business, today);
  const cpl = targets.values.cplCents ?? targets.values.costPerResultCents ?? null;
  const green = (await trackingHealth(business, dayShift(to, -13), to)).level === "green";
  const rows = await adsCampaignDays({ biz: [business], unassigned: false }, dataFrom, to);
  const O = schema.adsObjects;
  const camps = await db().select().from(O).where(and(eq(O.business, business), eq(O.level, "campaign"), isNull(O.removedAt)));
  const ids = [...new Set(rows.map((r) => r.campaignId))];
  const B = schema.adsBreakdownsDaily, S = schema.adsStatsDaily;
  const night = ids.length ? await db().select({ c: B.campaignExternalId, d: sql<string>`${B.date}::text`, n: sql<number>`sum(${B.clicks}) filter (where ${B.value} in ('00','01','02','03','04','05'))::int`, all: sql<number>`sum(${B.clicks})::int` })
    .from(B).where(and(eq(B.dimension, "hour"), inArray(B.campaignExternalId, ids), gte(B.date, dataFrom))).groupBy(B.campaignExternalId, B.date) : [];
  const inv = ids.length ? await db().select({ c: S.campaignExternalId, d: sql<string>`${S.date}::text`, n: S.invalidClicks }).from(S).where(and(eq(S.platform, "google"), eq(S.level, "campaign"), inArray(S.campaignExternalId, ids), gte(S.date, dataFrom))) : [];
  const D = schema.deals;
  const leadRows = await db().select({ d: sql<string>`((${D.createdAt}) at time zone 'Europe/Riga')::date::text`, campaign: D.campaign, source: D.source }).from(D).where(and(eq(D.business, business), gte(D.createdAt, new Date(Date.parse(`${dataFrom}T00:00:00Z`)))));
  const confirmations = await db().select().from(schema.marketingTrackingConfirmations).where(and(eq(schema.marketingTrackingConfirmations.business, business), eq(schema.marketingTrackingConfirmations.confirmed, true)));
  const counts = { attention: 0, alarm: 0, autopause: 0, observe: 0 };
  const events: ReplayEvent[] = [];
  const nameOf = (id: string) => camps.find((c) => c.externalId === id)?.name ?? rows.find((r) => r.campaignId === id)?.campaignName ?? id;
  for (const id of ids) {
    const mine = rows.filter((r) => r.campaignId === id);
    const platform = (mine[0]?.platform === "google" ? "google" : "meta") as "meta" | "google";
    const name = nameOf(id);
    const det = leadRows.some((l) => l.source === "meta_lead" && (l.campaign ?? "").trim().toLowerCase() === name.trim().toLowerCase());
    const conf = confirmations.some((c) => c.campaignId === id);
    const trust: LeadTrust = conf || det || green ? "business" : "unknown";
    const all: ReplayDay[] = [];
    for (let d = dataFrom; d <= to; d = dayShift(d, 1)) {
      const r = mine.find((x) => x.date === d);
      const nb = night.find((x) => x.c === id && x.d === d);
      all.push({ date: d, spendCents: r?.spendCents ?? 0, clicks: r?.clicks ?? 0, impressions: r?.impressions ?? 0, invalidClicks: null, leads: leadRows.filter((l) => l.d === d).length, nightClicks: nb ? nb.n : null, invalid: inv.find((x) => x.c === id && x.d === d)?.n ?? null });
    }
    const obj = camps.find((c) => c.externalId === id);
    const res = replayCampaign({ platform, campaignId: id, name, rows: all, days, dailyBudgetCents: obj?.budgetDailyCents ?? null, cplTargetCents: cpl, trust, t: prot.thresholds });
    counts.observe += res.observe;
    for (const e of res.events) counts[e.level]++;
    events.push(...res.events);
  }
  const { modeOf, processLevel, trackingGreen14 } = await import("./settings");
  const pauseLevel = await processLevel("ads.protect.pause");
  const green14 = green ? await trackingGreen14(business, to) : false;
  const acted = replayActions(events, {
    modeOf: (id) => { const obj = camps.find((c) => c.externalId === id); return effectiveMode({ mode: modeOf(prot, obj?.platform ?? "meta", id), processLevel: pauseLevel, calibrating: prot.calibrating, trackingGreen14: green14 }).mode; },
    exempt: (id) => { const obj = camps.find((c) => c.externalId === id); return isBrandName(nameOf(id)) || obj?.flags?.brand === true || obj?.flags?.doNotTouch === true; },
  });
  return {
    from, to, campaigns: ids.length, days, counts, acted, events: events.sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 100),
    notes: [
      "«Уровень» — до какой ступени дошли бы признаки; «сделали бы» — что при ТЕКУЩИХ режимах, исключениях (бренд, «не трогать») и лимитах (1 в день и 3 в неделю на кампанию, 2 в день на бизнес) случилось бы на самом деле. Обучение кампаний в прошлом неизвестно: оно здесь не исключено, поэтому пауз в жизни было бы не больше.",
      "Расчёт по дневным данным: окно «6 часов» принято как четверть дня; часовые признаки — только у Google (разбивка по часам).",
      "Дневной бюджет берётся сегодняшний; журнала визитов сайта за прошлое нет, поэтому признаки сайта (повторные IP, короткие визиты) не участвуют.",
      green ? "Трекинг зелёный: «0 заявок» считается по всем заявкам бизнеса." : "Трекинг не подтверждён: «0 заявок» не считается признаком там, где кампания не подтверждена.",
    ],
  };
}

// ------------------------------------------------------------------ weekly accuracy report

export type Accuracy = { business: Business; alerts: number; byLevel: Record<string, number>; truePos: number; falsePos: number; unlabeled: number; precision: number | null; savedCents: number; proposals: string[] };

export async function accuracy(business: Business, now = new Date(), days = 28): Promise<Accuracy> {
  const A = schema.adsAlerts;
  const rows = await db().select().from(A).where(and(eq(A.business, business), gte(A.createdAt, new Date(now.getTime() - days * 86_400_000)), sql`${A.kind} <> 'pacing'`));
  const truePos = rows.filter((r) => r.label === "true").length, falsePos = rows.filter((r) => r.label === "false").length;
  const byLevel: Record<string, number> = {};
  for (const r of rows) byLevel[r.level] = (byLevel[r.level] ?? 0) + 1;
  const savedCents = rows.filter((r) => r.label === "true" && r.actionId).reduce((a, r) => a + (r.lossEstimateCents ?? 0), 0);
  const proposals: string[] = [];
  const { loadProtection } = await import("./settings");
  const prot = await loadProtection(business, now);
  if (!prot.calibrating && falsePos + truePos >= 5) {
    const bySign = new Map<string, { f: number; t: number }>();
    for (const r of rows.filter((x) => x.label === "true" || x.label === "false")) for (const s of r.signals.filter((x) => x.on)) {
      const v = bySign.get(s.code) ?? { f: 0, t: 0 };
      if (r.label === "false") v.f++; else v.t++;
      bySign.set(s.code, v);
    }
    for (const [code, v] of bySign) if (v.f >= 3 && v.f > 2 * v.t) proposals.push(`${code} чаще ошибается (${v.f} ложных против ${v.t} верных): предлагаем порог строже на 20 %.`);
    if (falsePos === 0 && truePos >= 5) proposals.push("Ложных тревог не было: можно обсудить режим «Предлагать паузу» для проверенных кампаний (решает владелец).");
  }
  return { business, alerts: rows.length, byLevel, truePos, falsePos, unlabeled: rows.length - truePos - falsePos, precision: truePos + falsePos ? truePos / (truePos + falsePos) : null, savedCents, proposals };
}

export async function sendWeeklyProtectReport(now = new Date()): Promise<{ sent: number }> {
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const owners = await db().select().from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
  let sent = 0;
  for (const b of ["polar", "homestory"] as Business[]) {
    const a = await accuracy(b, now, 7);
    if (!a.alerts && !a.proposals.length) continue;
    const body = [
      `Срабатываний за неделю: ${a.alerts} (внимание ${a.byLevel.attention ?? 0}, тревога ${a.byLevel.alarm ?? 0}, автопауза ${a.byLevel.autopause ?? 0}).`,
      `Отмечено верных ${a.truePos}, ложных ${a.falsePos}, без отметки ${a.unlabeled}${a.precision != null ? ` · точность ${Math.round(a.precision * 100)} %` : ""}.`,
      a.savedCents ? `Сэкономлено (оценка): ${fmtMoney(a.savedCents)}.` : "",
      ...a.proposals.map((p) => `Предложение: ${p}`),
    ].filter(Boolean).join("\n");
    const r = await sendMarketing({ kind: "mkt_weekly", title: `${b === "polar" ? "Polar" : "HomeStory"}: защита бюджета за неделю`, body, actions: [{ key: "open", label: "Открыть в панели" }], href: "/marketing/protect?v=log", business: b, to: owners.filter((o) => (o.businesses as Business[]).includes(b)), dedupeKey: `mkt:protect:weekly:${b}:${ymd(now)}`, now });
    sent += r.created.length;
  }
  return { sent };
}
