/**
 * Competitor events K1 / K2 (M5-5, MARKETING-PLAN E.3, E.7, rules K1 and K2). The detection is deterministic code over our SERP snapshots (no model,
 * no network); the text of an event is built from its facts. Events inform: a Telegram message of type 1 («Нужно ваше внимание») for the ones
 * that matter, a feed entry on «Конкуренты», and the cards K1/K2 (rules/competitors.ts). No event ever changes an ad cabinet (rule «no retaliation»).
 *   K1 «Конкурентное давление / стал агрессивнее на наших ключах»: `new_advertiser` (appeared ≥ 3 of 7 days on a hot cluster), `advertiser_up`.
 *   K2 «Пропали из выдачи»: `our_gone` (our ad is missing ≥ 2 days on a hot cluster while the campaign is on), `competitor_gone` («выключил рекламу»).
 * Below `minSnapshots` (7) in the last 7 days nothing is concluded: the line «Наблюдаем» says why.
 */
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, CompetitorEventKind } from "@/lib/db/schema";
import { dayShift } from "@/lib/marketing/period";
import { competitorFor, competitorDomainMap, type DomainMap } from "./store";
import { isAdBlock } from "./serp/ingest";

export type DayCluster = { day: string; cluster: string; snapshots: number; /** domain → snapshots of the day that showed it in an ad block (our domains excluded) */ ads: Record<string, number>; usAds: number };
export type EventParams = { minSnapshots: number; baseMinSnapshots: number; newDays: number; upDelta: number; upMin: number; goneDays: number; baseShare: number };
export const EVENT_DEFAULTS: EventParams = { minSnapshots: 7, baseMinSnapshots: 3, newDays: 3, upDelta: 0.3, upMin: 0.5, goneDays: 2, baseShare: 0.5 };

export type DetectedEvent = {
  kind: CompetitorEventKind; ruleKey: "K1" | "K2"; cluster: string; domain: string | null; competitorId: string | null; name: string | null;
  payload: Record<string, unknown>; text: string; dedupeKey: string; notify: boolean; day: string;
};
export type DetectCtx = { today: string; competitors: DomainMap; /** null = no Google campaign is known (do not claim «while the campaign is on») */ campaignActive: boolean | null };

const pct = (x: number) => `${Math.round(x * 100)} %`;
const dayWord = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "день" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "дня" : "дней"}`;
/** ISO-ish week key: the same event is not repeated within a week. */
export const weekKey = (day: string) => { const d = new Date(`${day}T00:00:00Z`); const dow = (d.getUTCDay() + 6) % 7; return dayShift(day, -dow); };

type Window = { days: DayCluster[]; snaps: number; withData: number };
function win(rows: DayCluster[], from: string, to: string): Window {
  const days = rows.filter((r) => r.day >= from && r.day <= to && r.snapshots > 0);
  return { days, snaps: days.reduce((a, r) => a + r.snapshots, 0), withData: days.length };
}
const presenceDays = (w: Window, domain: string) => w.days.filter((r) => (r.ads[domain] ?? 0) > 0).length;
const share = (w: Window, domain: string) => (w.withData ? presenceDays(w, domain) / w.withData : 0);

export type DetectResult = { events: DetectedEvent[]; watches: { cluster: string; text: string }[] };

export function detectEvents(rows: DayCluster[], ctx: DetectCtx, p: EventParams = EVENT_DEFAULTS): DetectResult {
  const out: DetectResult = { events: [], watches: [] };
  const wk = weekKey(ctx.today);
  const clusters = [...new Set(rows.map((r) => r.cluster))].sort();
  for (const cluster of clusters) {
    const mine = rows.filter((r) => r.cluster === cluster);
    const last7 = win(mine, dayShift(ctx.today, -6), ctx.today);
    const base = win(mine, dayShift(ctx.today, -20), dayShift(ctx.today, -7));
    const prior = win(mine, dayShift(ctx.today, -9), dayShift(ctx.today, -2));
    const goneW = win(mine, dayShift(ctx.today, -(p.goneDays - 1)), ctx.today);
    const mk = (kind: CompetitorEventKind, ruleKey: "K1" | "K2", domain: string | null, payload: Record<string, unknown>, text: string, notify: boolean): DetectedEvent => {
      const comp = domain ? competitorFor(ctx.competitors, domain) : null;
      return { kind, ruleKey, cluster, domain, competitorId: comp?.id ?? null, name: comp?.name ?? null, payload: { ...payload, ...(domain ? { domain } : {}), ...(comp ? { competitor: comp.name } : {}) }, text, dedupeKey: `${kind}:${cluster}:${domain ?? "us"}:${wk}`, notify, day: ctx.today };
    };
    const label = (d: string) => competitorFor(ctx.competitors, d)?.name ?? d;

    // ---- K1: pressure (needs a week of snapshots; history of the base window to call somebody «new»)
    if (last7.snaps < p.minSnapshots) {
      if (last7.snaps > 0) out.watches.push({ cluster, text: `Наблюдаем «${cluster}»: снимков за 7 дней ${last7.snaps} из ${p.minSnapshots} нужных. Выводы о конкурентах будут позже.` });
    } else {
      const domains = new Set(last7.days.flatMap((r) => Object.keys(r.ads)));
      for (const d of [...domains].sort()) {
        const nowDays = presenceDays(last7, d), nowShare = share(last7, d), baseShare = share(base, d);
        if (base.snaps >= p.baseMinSnapshots && presenceDays(base, d) === 0 && nowDays >= p.newDays) {
          out.events.push(mk("new_advertiser", "K1", d, { daysOfSeven: nowDays, share7: Math.round(nowShare * 100) },
            `Новый рекламодатель по «${cluster}»: ${label(d)} показывался ${nowDays} из 7 дней (до этого в выдаче его не было).`, true));
        } else if (base.snaps >= p.baseMinSnapshots && baseShare > 0 && nowShare >= p.upMin && nowShare - baseShare >= p.upDelta) {
          out.events.push(mk("advertiser_up", "K1", d, { share7: Math.round(nowShare * 100), shareBase: Math.round(baseShare * 100) },
            `${label(d)} стал заметнее по «${cluster}»: в рекламе ${pct(nowShare)} дней против ${pct(baseShare)} раньше.`, true));
        }
      }
    }

    // ---- K2: gone from the results
    const twoDays = goneW.withData >= p.goneDays;
    if (twoDays && prior.withData >= p.baseMinSnapshots) {
      const usBefore = prior.days.filter((r) => r.usAds > 0).length / prior.withData;
      const usGone = goneW.days.every((r) => r.usAds === 0);
      if (usGone && usBefore >= p.baseShare && ctx.campaignActive !== false) {
        out.events.push(mk("our_gone", "K2", null, { goneDays: p.goneDays, shareBefore: Math.round(usBefore * 100), campaignActive: ctx.campaignActive },
          `Нашей рекламы нет в выдаче по «${cluster}» уже ${dayWord(p.goneDays)}, хотя раньше она показывалась в ${pct(usBefore)} дней${ctx.campaignActive ? "; кампания включена" : ""}.`, true));
      }
      for (const d of new Set(prior.days.flatMap((r) => Object.keys(r.ads)))) {
        if (share(prior, d) >= p.baseShare && goneW.days.every((r) => (r.ads[d] ?? 0) === 0)) {
          out.events.push(mk("competitor_gone", "K2", d, { goneDays: p.goneDays, shareBefore: Math.round(share(prior, d) * 100) },
            `${label(d)} пропал из рекламы по «${cluster}» на ${dayWord(p.goneDays)} (раньше был в ${pct(share(prior, d))} дней). Возможно, выключил рекламу или исчерпал бюджет.`, false));
        }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ loading

/** Hot keywords: intent `hot`; a business without any hot watched keyword counts all watched keywords as hot. */
export async function loadPresence(business: Business, today: string, days = 21): Promise<DayCluster[]> {
  const S = schema.serpSnapshots, I = schema.serpItems, K = schema.kwKeywords;
  const from = dayShift(today, -(days - 1));
  const snaps = await db().select({ id: S.id, day: S.day, keywordId: S.keywordId, cluster: K.cluster, text: K.text, intent: K.intent }).from(S).innerJoin(K, eq(K.id, S.keywordId))
    .where(and(eq(S.business, business), gte(S.day, from), lte(S.day, today), sql`${S.status} in ('ok','empty')`, sql`${S.slot} <> 'probe'`));
  if (!snaps.length) return [];
  const anyHot = snaps.some((s) => s.intent === "hot");
  const use = snaps.filter((s) => !anyHot || s.intent === "hot");
  const items = await db().select({ snapshotId: I.snapshotId, block: I.block, domain: I.domain, isUs: I.isUs }).from(I).where(inArray(I.snapshotId, use.map((s) => s.id)));
  const bySnap = new Map<string, typeof items>();
  for (const it of items) { const a = bySnap.get(it.snapshotId) ?? []; a.push(it); bySnap.set(it.snapshotId, a); }
  const agg = new Map<string, DayCluster>();
  for (const s of use) {
    const cluster = s.cluster || s.text, key = `${s.day}|${cluster}`;
    const e = agg.get(key) ?? { day: s.day, cluster, snapshots: 0, ads: {}, usAds: 0 };
    e.snapshots++;
    const its = (bySnap.get(s.id) ?? []).filter((x) => isAdBlock(x.block));
    if (its.some((x) => x.isUs)) e.usAds++;
    for (const d of new Set(its.filter((x) => !x.isUs).map((x) => x.domain))) e.ads[d] = (e.ads[d] ?? 0) + 1;
    agg.set(key, e);
  }
  return [...agg.values()];
}

/** Is a Google campaign of the business enabled? `null` when none is known (then no «while the campaign is on» is claimed). */
export async function campaignActive(business: Business): Promise<boolean | null> {
  const O = schema.adsObjects;
  const camps = await db().select({ status: O.status }).from(O).where(and(eq(O.platform, "google"), eq(O.business, business), eq(O.level, "campaign"), isNull(O.removedAt)));
  if (!camps.length) return null;
  return camps.some((c) => String(c.status ?? "").toUpperCase() === "ENABLED");
}

export type RecordResult = { created: { id: string; ev: DetectedEvent }[]; seen: number };

/** Persist; the unique `dedupe_key` makes a repeated run silent. */
export async function recordEvents(business: Business, events: DetectedEvent[]): Promise<RecordResult> {
  const E = schema.competitorEvents;
  const created: RecordResult["created"] = [];
  for (const ev of events) {
    const [row] = await db().insert(E).values({ business, kind: ev.kind, ruleKey: ev.ruleKey, competitorId: ev.competitorId, keywordCluster: ev.cluster, payload: ev.payload, text: ev.text, day: ev.day, dedupeKey: ev.dedupeKey }).onConflictDoNothing().returning({ id: E.id });
    if (row) created.push({ id: row.id, ev });
  }
  return { created, seen: events.length - created.length };
}

/** Telegram type 1 for the new events that matter: one message per business and run, three lines at most. */
export async function notifyEvents(business: Business, created: RecordResult["created"], now = new Date()): Promise<number> {
  const mine = created.filter((c) => c.ev.notify);
  if (!mine.length) return 0;
  const [{ sendMarketing }, T] = await Promise.all([import("@/lib/marketing/notify/send"), import("@/lib/marketing/notify/templates")]);
  const msg = T.competitorsAttention(business, mine.map((c) => c.ev.text), { total: mine.length });
  const r = await sendMarketing({ ...msg, business, dedupeKey: `competitors:${business}:${mine[0]!.id}`, entity: { type: "competitor_event", id: mine[0]!.id }, now });
  await db().update(schema.competitorEvents).set({ notifiedAt: now }).where(inArray(schema.competitorEvents.id, mine.map((m) => m.id)));
  return r.created.length;
}

/** `serp.events`: detect → record → notify. Runs after every batch of snapshots. */
export async function runSerpEvents(business: Business, today: string, now = new Date(), p: EventParams = EVENT_DEFAULTS): Promise<{ events: number; created: number; notified: number; watches: { cluster: string; text: string }[] }> {
  const [rows, comps, active] = await Promise.all([loadPresence(business, today), competitorDomainMap(business), campaignActive(business)]);
  const d = detectEvents(rows, { today, competitors: comps, campaignActive: active }, p);
  const rec = await recordEvents(business, d.events);
  const notified = await notifyEvents(business, rec.created, now);
  return { events: d.events.length, created: rec.created.length, notified, watches: d.watches };
}
