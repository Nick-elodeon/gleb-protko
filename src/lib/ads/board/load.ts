/**
 * Данные экрана «Реклама» (как в Social Assist) для ОДНОГО бизнеса: каждая выборка с `business = …` в WHERE, Meta-кабинеты бизнеса, без
 * обращения к сети (всё из синхронизации панели). Деньги видит только тот, у кого `ads.read` для этого бизнеса (проверяет страница).
 */
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { dayShift } from "@/lib/marketing/period";
import { add, buildActions, costPer, dimension, fatigue, funnel, judge, resultKindOf, sum, type BoardAction, type DayRow, type Dimension, type Fatigue, type FunnelStep, type Judged, type ObjMeta, type ResultKind, type Totals } from "./model";

export const BOARD_PERIODS = { "7": 7, "30": 30, "90": 90 } as const;
export type BoardPeriod = keyof typeof BOARD_PERIODS;
export const fmtMoney = (c: number | null) => (c == null ? "—" : `${(c / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`);

export type Board = {
  business: Business; period: BoardPeriod; from: string; to: string; k: ResultKind; currency: string; timezone: string; syncedAt: string | null; accounts: number;
  total: Totals; prev: Totals; funnel: FunnelStep[];
  daily: { date: string; spendCents: number; results: number; costCents: number | null; ctr: number | null; impressions: number }[];
  prevDaily: { date: string; spendCents: number; results: number }[];
  campaigns: Judged[]; adsets: Judged[]; ads: Judged[]; meta: Map<string, ObjMeta>; fatigueByAd: Map<string, Fatigue>;
  actions: BoardAction[]; dims: Dimension[]; breakdowns: { key: string; label: string; rows: { value: string; spendCents: number; impressions: number; clicks: number; leads: number; share: number; cost: number | null }[] }[];
  dow: { day: string; spendCents: number; results: number }[];
};

const LANDING = ["landing_page_view", "omni_landing_page_view"];
const DOW = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const BD_LABEL: Record<string, string> = { age_gender: "Возраст и пол", placement: "Где показывали", device: "Устройство", region: "Регион" };
const GENDER: Record<string, string> = { male: "мужчины", female: "женщины", unknown: "не указан" };
const PLACE: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", audience_network: "сайты партнёров", messenger: "Messenger", threads: "Threads", feed: "лента", story: "истории", reels: "Reels", instagram_stories: "истории", instagram_reels: "Reels", facebook_reels: "Reels", video_feeds: "видео", marketplace: "Marketplace", search: "поиск", explore: "интересное", instream_video: "в видео", right_hand_column: "справа" };
export const prettyValue = (dim: string, v: string) => {
  if (dim === "age_gender") { const [a, g] = v.split("|"); return `${a} · ${GENDER[g ?? ""] ?? g}`; }
  if (dim === "placement") return v.split("|").map((x) => PLACE[x] ?? x.replace(/_/g, " ")).join(" · ");
  return v.replace(/_/g, " ");
};

async function dayRows(business: Business, from: string, to: string): Promise<DayRow[]> {
  const S = schema.adsStatsDaily;
  const raw = await db().select().from(S).where(and(eq(S.business, business), eq(S.platform, "meta"), eq(S.level, "ad"), gte(S.date, from), lte(S.date, to)));
  // one row per ad and day: the API copy wins over a CSV / manual one
  const best = new Map<string, (typeof raw)[number]>();
  for (const r of raw) { const k = `${r.objectExternalId}|${r.date}`; const ex = best.get(k); if (!ex || (ex.source !== "api" && r.source === "api")) best.set(k, r); }
  return [...best.values()].map((r) => ({
    date: r.date, adId: r.objectExternalId, campaignId: r.campaignExternalId, spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, frequency: r.frequency,
    clicks: r.clicks, linkClicks: r.linkClicks, leads: r.leads, messages: r.messages, purchases: r.purchases, purchaseValueCents: r.purchaseValueCents,
    landingViews: Math.max(0, ...LANDING.map((k) => Number(r.actions?.[k] ?? 0) || 0)),
  }));
}

export async function loadBoard(business: Business, period: BoardPeriod, today: string): Promise<Board> {
  const days = BOARD_PERIODS[period] ?? 30;
  const to = dayShift(today, -1), from = dayShift(to, -(days - 1)), prevTo = dayShift(from, -1), prevFrom = dayShift(prevTo, -(days - 1));
  const [rows, prevRows] = await Promise.all([dayRows(business, from, to), dayRows(business, prevFrom, prevTo)]);
  const k = resultKindOf(rows.length ? rows : prevRows);
  const O = schema.adsObjects;
  const objs = await db().select().from(O).where(and(eq(O.business, business), eq(O.platform, "meta"), isNull(O.removedAt), inArray(O.level, ["campaign", "adset", "ad"])));
  const meta = new Map<string, ObjMeta>(objs.map((o) => [o.externalId, {
    id: o.id, externalId: o.externalId, level: o.level as ObjMeta["level"], name: o.name || o.externalId, status: o.effectiveStatus ?? o.status, parent: o.parentExternalId, campaign: o.campaignExternalId,
    learning: o.learningState, lang: o.lang, format: o.creative?.format ?? null, thumbnailUrl: o.creative?.thumbnailUrl ?? null, title: o.creative?.title ?? null, body: o.creative?.body ?? null, dailyCents: o.budgetDailyCents,
  }]));
  const total = sum(rows, k), prev = sum(prevRows, k);
  const group = (key: (r: DayRow) => string | null) => {
    const m = new Map<string, Totals>();
    for (const r of rows) { const g = key(r); if (!g) continue; m.set(g, add(m.get(g) ?? sum([], k), r, k)); }
    return m;
  };
  const nameOf = (id: string) => meta.get(id)?.name ?? id;
  const list = (m: Map<string, Totals>, level: Judged["level"]) => [...m].map(([externalId, t]) => ({ externalId, level, name: nameOf(externalId), t }));
  const campaigns = judge(list(group((r) => r.campaignId), "campaign"), total);
  const adsets = judge(list(group((r) => meta.get(r.adId)?.parent ?? null), "adset"), total);
  const ads = judge(list(group((r) => r.adId), "ad"), total);
  const byAd = new Map<string, DayRow[]>();
  for (const r of rows) byAd.set(r.adId, [...(byAd.get(r.adId) ?? []), r]);
  const fatigueByAd = new Map([...byAd].map(([id, rs]) => [id, fatigue(rs, k, from, to)]));
  const actions = buildActions({ k, account: total, campaigns, adsets, ads, meta, fatigueByAd, money: fmtMoney });

  const perDay = (rs: DayRow[], a: string, b: string) => {
    const out: { date: string; spendCents: number; results: number; costCents: number | null; ctr: number | null; impressions: number }[] = [];
    for (let d = a; d <= b; d = dayShift(d, 1)) { const t = sum(rs.filter((r) => r.date === d), k); out.push({ date: d, spendCents: t.spendCents, results: t.results, costCents: costPer(t.spendCents, t.results), ctr: t.impressions ? ((t.linkClicks || t.clicks) / t.impressions) * 100 : null, impressions: t.impressions }); }
    return out;
  };
  const dowM = new Map<number, { spendCents: number; results: number }>();
  for (const r of rows) { const d = new Date(`${r.date}T12:00:00Z`).getUTCDay(); const e = dowM.get(d) ?? { spendCents: 0, results: 0 }; e.spendCents += r.spendCents; e.results += r.purchases * Number(k === "purchase") + (r.leads + r.messages) * Number(k === "lead") + r.linkClicks * Number(k === "link_click"); dowM.set(d, e); }

  // segments of «что выигрывает»: format and language of the ads, and the breakdowns of Meta (leads only there)
  const dims: Dimension[] = [
    dimension("format", "Формат", group((r) => ({ video: "видео", image: "картинка", carousel: "карусель" } as Record<string, string>)[meta.get(r.adId)?.format ?? ""] ?? "другое")),
    dimension("lang", "Язык кампании", group((r) => (meta.get(r.campaignId)?.lang ?? "").toUpperCase() || null)),
  ];
  const B = schema.adsBreakdownsDaily;
  const bd = await db().select({ dim: B.dimension, value: B.value, spend: sql<number>`sum(${B.spendCents})::int`, imp: sql<number>`sum(${B.impressions})::int`, clicks: sql<number>`sum(${B.clicks})::int`, leads: sql<number>`sum(${B.leads})::int` })
    .from(B).where(and(eq(B.business, business), eq(B.platform, "meta"), gte(B.date, from), lte(B.date, to), inArray(B.dimension, ["age_gender", "placement", "device", "region"]))).groupBy(B.dimension, B.value);
  const breakdowns = ["age_gender", "placement", "device", "region"].map((key) => {
    const rs = bd.filter((r) => r.dim === key);
    const tot = rs.reduce((a, r) => a + r.spend, 0);
    return { key, label: BD_LABEL[key]!, rows: rs.map((r) => ({ value: prettyValue(key, r.value), spendCents: r.spend, impressions: r.imp, clicks: r.clicks, leads: r.leads, share: tot ? r.spend / tot : 0, cost: costPer(r.spend, r.leads) })).sort((a, b) => b.spendCents - a.spendCents).slice(0, 12) };
  }).filter((x) => x.rows.length);
  if (k === "lead") for (const b of breakdowns.filter((x) => x.key === "age_gender" || x.key === "placement")) {
    const m = new Map<string, Totals>();
    for (const r of b.rows) m.set(r.value, { ...sum([], k), spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads, results: r.leads });
    dims.push(dimension(b.key, b.label, m));
  }

  const [acc] = await db().select({ n: sql<number>`count(*)::int`, cur: sql<string | null>`min(${schema.adAccounts.currency})`, tz: sql<string | null>`min(${schema.adAccounts.timezone})`, synced: sql<string | null>`max(${schema.adAccounts.syncedAt})::text` })
    .from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "meta"), eq(schema.adAccounts.defaultBusiness, business)));
  return {
    business, period, from, to, k, currency: acc?.cur ?? "EUR", timezone: acc?.tz ?? "Europe/Riga", syncedAt: acc?.synced ?? null, accounts: acc?.n ?? 0,
    total, prev, funnel: funnel(total, k, fmtMoney), daily: perDay(rows, from, to), prevDaily: perDay(prevRows, prevFrom, prevTo).map(({ date, spendCents, results }) => ({ date, spendCents, results })),
    campaigns, adsets, ads, meta, fatigueByAd, actions, dims, breakdowns,
    dow: [1, 2, 3, 4, 5, 6, 0].map((d) => ({ day: DOW[d]!, ...(dowM.get(d) ?? { spendCents: 0, results: 0 }) })),
  };
}
