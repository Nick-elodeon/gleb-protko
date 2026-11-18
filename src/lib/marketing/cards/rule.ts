/**
 * Engine rule `marketing.cards.daily` (M1-5): 07:30 Riga, after the night sync, one run per business and day. Switched on by the flag
 * `marketing.assistant` (off by default); the rule itself starts at level 1 («только напомнить») and never touches an ad cabinet.
 * After the cards are written the owner gets the morning message of type 4 (≤ 3 advices per business, M1-10).
 */
import type { Business } from "../../db/schema";
import { defineRule } from "../../engine/registry";
import { loadFeatureFlags } from "../../auth/flags";
import { ymd } from "../../time";
import { dayShift } from "../period";
import { runCardsEngine } from "./store";

const minutesRiga = (d: Date) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
};
export const CARDS_RUN_AT_MIN = 7 * 60 + 30;

/** Businesses with ad data in the last 28 days. */
async function businessesWithData(today: string): Promise<Business[]> {
  const { adsLastDayByBusiness } = await import("../../ads/repo");
  const from = dayShift(today, -28);
  return (await adsLastDayByBusiness()).filter((r) => r.last >= from).map((r) => r.business);
}

defineRule({
  key: "marketing.cards.daily", title: "Маркетинг: карточки правил", business: null, defaultLevel: 1, maxLevel: 1,
  sweep: async ({ now }) => {
    if (minutesRiga(now) < CARDS_RUN_AT_MIN) return [];
    if ((await loadFeatureFlags())["marketing.assistant"] !== true) return [];
    const today = ymd(now);
    return (await businessesWithData(today)).map((b) => ({ key: `${b}:${today}`, data: { business: b } }));
  },
  runHit: async ({ now }, hit) => {
    const business = hit.data?.business as Business;
    const run = await runCardsEngine(business, now);
    let notified = 0;
    // M3-5: explanations before the morning message (template text when the flag / key / budget is missing; never blocks the cards)
    try { await (await import("../../ads/agents/explainer")).explainLiveCards(business, now); } catch (e) { console.error("[marketing.cards.daily] explain", (e as Error).message); }
    try { notified = (await (await import("../notify/send")).sendDailyRecommendations(business, now)).created.length; } catch (e) { console.error("[marketing.cards.daily] notify", (e as Error).message); }
    return { status: "succeeded", steps: [{ action: "cards", status: "ok", output: { created: run.created, updated: run.updated, expired: run.expired, active: run.active, queued: run.queued, urgent: run.urgent, notified } }] };
  },
});

/** Type 6 (M1-10): once a day at 09:00 Riga, a warning about an Instagram/Meta token that expires within 6 days (then every day to the end). */
defineRule({
  key: "marketing.connections.daily", title: "Маркетинг: сбои подключений", business: null, defaultLevel: 1, maxLevel: 1,
  sweep: async ({ now }) => {
    if (minutesRiga(now) < 9 * 60) return [];
    if ((await loadFeatureFlags())["marketing.v2"] !== true) return [];
    const today = ymd(now);
    return [{ key: today, data: { today } }];
  },
  runHit: async ({ now }) => {
    const { checkTokenExpiry } = await import("../notify/send");
    const sent = await checkTokenExpiry(now);
    return { status: "succeeded", steps: [{ action: "token_expiry", status: "ok", output: { sent } }] };
  },
});
