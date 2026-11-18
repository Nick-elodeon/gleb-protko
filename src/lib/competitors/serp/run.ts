/**
 * `serp.daily` (M5-1, E.5): snapshots of our Google results from Riga for the keywords marked «следить» (`kw_keywords.watch_serp`).
 * Slots: `morning` 10:00 — every watched keyword; `noon` 15:00 and `evening` 20:00 — hot keywords only (if the owner left «лишние снимки» on).
 * The monthly limit of the provider is checked BEFORE each call (planned price); at the limit the run stops, nothing is retried, the owner is told once a month.
 * Idempotent: a (keyword, day, slot) that has a snapshot is skipped; a failed one is tried again. The panel never clicks and never opens an ad.
 */
import { and, eq, notInArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { IntegrationHttpError } from "@/lib/integrations/http";
import { safeMessage } from "@/lib/integrations/redact";
import { ymd } from "@/lib/time";
import { getScannerSettings } from "../store";
import { monthSpendMicros, withinLimit } from "./budget";
import { loadSerp, markSerpBroken } from "./connect";
import { recomputePositions, snapshotContext, storeSnapshot } from "./ingest";

export type SerpSlot = "morning" | "noon" | "evening";
export const SLOT_HOUR: Record<SerpSlot, number> = { morning: 10, noon: 15, evening: 20 };
const BUSINESSES: Business[] = ["polar", "homestory"];

export type SerpRunResult = {
  slot: SerpSlot; day: string; snapshots: number; skipped: number; failed: number; costMicros: number;
  stopped: null | "no_credential" | "limit" | "auth" | "errors"; businesses: Business[];
};

export async function watchedKeywords(business: Business, slot: SerpSlot, hotExtra: boolean) {
  const K = schema.kwKeywords;
  const rows = await db().select().from(K).where(and(eq(K.business, business), eq(K.watchSerp, true), notInArray(K.status, ["negative", "rejected"])));
  return slot === "morning" ? rows : hotExtra ? rows.filter((r) => r.intent === "hot") : [];
}

export async function runSerpSlot(slot: SerpSlot, o: { now?: Date; businesses?: Business[]; events?: boolean } = {}): Promise<SerpRunResult> {
  const now = o.now ?? new Date(), day = ymd(now);
  const res: SerpRunResult = { slot, day, snapshots: 0, skipped: 0, failed: 0, costMicros: 0, stopped: null, businesses: [] };
  const serp = await loadSerp();
  if (!serp) return { ...res, stopped: "no_credential" };
  let spent = await monthSpendMicros(now);
  let consecutive = 0;
  for (const business of o.businesses ?? BUSINESSES) {
    const st = await getScannerSettings(business);
    if (!st.enabled) continue;
    const kws = await watchedKeywords(business, slot, st.hotExtra);
    if (!kws.length) continue;
    const ctx = await snapshotContext(business);
    res.businesses.push(business);
    for (const k of kws) {
      const S = schema.serpSnapshots;
      const [ex] = await db().select({ status: S.status }).from(S).where(and(eq(S.keywordId, k.id), eq(S.day, day), eq(S.slot, slot)));
      if (ex && ex.status !== "failed") { res.skipped++; continue; }
      if (!withinLimit(spent, serp.provider.estCostMicros, serp.limitMicros)) { res.stopped = "limit"; break; }
      const meta = { business, keywordId: k.id, day, slot, takenAt: now, location: st.location, lang: k.lang, device: st.device, provider: serp.provider.key };
      try {
        const result = await serp.provider.query({ keyword: k.text, lang: k.lang, location: st.location, device: st.device }, serp.auth);
        const out = await storeSnapshot(meta, { result }, ctx);
        spent += result.costMicros; res.costMicros += result.costMicros; res.snapshots += out.skipped ? 0 : 1; consecutive = 0;
      } catch (e) {
        const msg = safeMessage(e, [serp.auth.password, serp.auth.login]);
        await storeSnapshot(meta, { error: new Error(msg) }, ctx);
        res.failed++; consecutive++;
        if (e instanceof IntegrationHttpError && (e.status === 401 || e.status === 403)) { await markSerpBroken(serp.id, msg); res.stopped = "auth"; break; }
        if (e instanceof IntegrationHttpError && e.status === 402) { res.stopped = "limit"; break; }
        if (consecutive >= 3) { res.stopped = "errors"; break; }
      }
    }
    if (res.stopped === "auth" || res.stopped === "limit" || res.stopped === "errors") break;
  }
  for (const business of res.businesses) {
    await recomputePositions(business, day);
    if (o.events !== false) { const { runSerpEvents } = await import("../events"); await runSerpEvents(business, day, now); }
  }
  if (res.stopped === "limit") await notifyLimit(now, serp.limitMicros).catch(() => undefined);
  if (res.stopped === "auth") await notifyBroken(now).catch(() => undefined);
  return res;
}

async function ownerNotice(text: string, key: string, now: Date) {
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const { recipientsFor } = await import("@/lib/marketing/notify/send");
  const to = await recipientsFor(null, "mkt_attention");
  await sendMarketing({ kind: "mkt_attention", title: "Конкуренты: нужно ваше внимание", body: text, actions: [{ key: "open", label: "Открыть «Конкуренты»" }], href: "/marketing/competitors", business: null, dedupeKey: key, to, now });
}
async function notifyLimit(now: Date, limitMicros: number) {
  await ownerNotice(`Месячный лимит снимков выдачи исчерпан (${(limitMicros / 1e6).toFixed(0)} $). Новые снимки остановлены до следующего месяца; поднять лимит можно в «Подключениях».`, `serp-limit:${ymd(now).slice(0, 7)}`, now);
}
async function notifyBroken(now: Date) {
  await ownerNotice("Поставщик выдачи не принимает логин и пароль API. Снимки остановлены: введите данные заново в «Подключениях».", `serp-auth:${ymd(now)}`, now);
}


/** Plan 4.4 п.4: a probe snapshot of up to 3 keywords per business — does the ad block come back for Riga on LV/RU? Stored under the slot `probe` (counted in the monthly spend, ignored by the share and event queries). */
export async function probeSerp(o: { now?: Date } = {}): Promise<{ business: Business; keyword: string; lang: string; ok: boolean; hasAdBlock: boolean; items: number; error?: string }[]> {
  const serp = await loadSerp();
  if (!serp) return [];
  const out: Awaited<ReturnType<typeof probeSerp>> = [];
  let spent = await monthSpendMicros(o.now ?? new Date());
  for (const business of BUSINESSES) {
    const st = await getScannerSettings(business);
    const K = schema.kwKeywords;
    const kws = (await db().select().from(K).where(and(eq(K.business, business), notInArray(K.status, ["negative", "rejected"])))).sort((a, b) => Number(b.watchSerp) - Number(a.watchSerp)).slice(0, 3);
    for (const k of kws) {
      if (!withinLimit(spent, serp.provider.estCostMicros, serp.limitMicros)) return out;
      const meta = { business, keywordId: k.id, day: ymd(o.now ?? new Date()), slot: "probe", takenAt: o.now ?? new Date(), location: st.location, lang: k.lang, device: st.device, provider: serp.provider.key };
      try { const r = await serp.provider.query({ keyword: k.text, lang: k.lang, location: st.location, device: st.device }, serp.auth); spent += r.costMicros; await storeSnapshot(meta, { result: r }, await snapshotContext(business)); out.push({ business, keyword: k.text, lang: k.lang, ok: true, hasAdBlock: r.hasAdBlock, items: r.items.length }); }
      catch (e) { out.push({ business, keyword: k.text, lang: k.lang, ok: false, hasAdBlock: false, items: 0, error: safeMessage(e, [serp.auth.password]) }); }
    }
  }
  return out;
}
