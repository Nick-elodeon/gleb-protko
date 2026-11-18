/**
 * Engine rule `serp.daily` (M5-1, plan 5.8б: «max 4, тратит ≤ лимита»): at 10:00 / 15:00 / 20:00 Riga it queues the snapshot job of the slot, once per day and slot.
 * The work itself runs in the queue `serp-daily` (it can take minutes and has its own retry rules); the rule only gives the owner the level switch and the journal.
 * Switched on by the flag `ads.competitors` (off by default) and by the provider connection. Never touches an ad cabinet.
 */
import { defineRule } from "../engine/registry";
import { loadFeatureFlags } from "../auth/flags";
import { ymd } from "../time";
import { SLOT_HOUR, type SerpSlot } from "./serp/run";

const minutesRiga = (d: Date) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
};

defineRule({
  key: "serp.daily", title: "Конкуренты: снимки выдачи", business: null, defaultLevel: 1, maxLevel: 4,
  sweep: async ({ now }) => {
    if ((await loadFeatureFlags())["ads.competitors"] !== true) return [];
    const today = ymd(now), m = minutesRiga(now);
    const slots = (Object.keys(SLOT_HOUR) as SerpSlot[]).filter((s) => m >= SLOT_HOUR[s] * 60 && m < SLOT_HOUR[s] * 60 + 180);
    return slots.map((slot) => ({ key: `${slot}:${today}`, data: { slot, day: today } }));
  },
  runHit: async (_ctx, hit) => {
    const { enqueue, Q } = await import("../queue");
    const slot = hit.data?.slot as SerpSlot, day = hit.data?.day as string;
    await enqueue(Q.serpDaily, { slot, day }, { singletonKey: `serp:${slot}:${day}` });
    return { status: "succeeded", steps: [{ action: "queue", status: "ok", output: { slot, day } }] };
  },
});
