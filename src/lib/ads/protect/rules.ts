/**
 * Autopilot processes of the protection (MARKETING-PLAN F.8, F.10, 5.8б). Everything is gated by the flag `ads.protection` (off).
 *   ads.protect.sweep       every 15 min (one run per quarter of an hour): signs → levels → alerts → actions by mode. API is not called.
 *   ads.protect.pause       level holder: 1 notify (default), 3 propose, 4 autopause («Сам», only per campaign, owner with step-up).
 *   ads.protect.ip_exclude  level holder: 1 only show the IPs in the alert (default), 3 prepare the «Решение» by itself.
 *   ads.protect.revert      level holder: 4 (default) — automatic returns of autopauses run by the rules of M3-11; below 4 a person decides.
 *   ads.protect.report      Monday 08:20: accuracy of the alerts (labels), estimated money saved, threshold proposals after calibration.
 *   ads.protect.maintenance daily 03:25: retention of `site_hits` / hourly, IP exclusions coming to their end → removal «Решения».
 */
import { defineRule } from "@/lib/engine/registry";
import { loadFeatureFlags } from "@/lib/auth/flags";

const on = async () => (await loadFeatureFlags())["ads.protection"] === true;
const rigaParts = (d: Date) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { h: Number(g("hour")), m: Number(g("minute")), wd: g("weekday") };
};
export const quarterKey = (d: Date) => new Date(Math.floor(d.getTime() / 900_000) * 900_000).toISOString().slice(0, 16);

defineRule({
  key: "ads.protect.sweep", title: "Защита бюджета: проверка каждые 15 минут", business: null, defaultLevel: 4, maxLevel: 4,
  sweep: async ({ now }) => ((await on()) ? [{ key: quarterKey(now) }] : []),
  runHit: async ({ now }) => {
    const { runProtectSweep } = await import("./sweep");
    const r = await runProtectSweep(now);
    return { status: "succeeded", steps: [{ action: "sweep", status: r.ok ? "ok" : "failed", output: r }] };
  },
});

defineRule({ key: "ads.protect.pause", title: "Защита бюджета: пауза кампании", business: null, defaultLevel: 1, maxLevel: 4 });
defineRule({ key: "ads.protect.ip_exclude", title: "Защита бюджета: исключение IP", business: null, defaultLevel: 1, maxLevel: 3 });
defineRule({ key: "ads.protect.revert", title: "Защита бюджета: возврат после автопаузы", business: null, defaultLevel: 4, maxLevel: 4 });

defineRule({
  key: "ads.protect.report", title: "Защита бюджета: недельный отчёт точности", business: null, defaultLevel: 1, maxLevel: 4,
  sweep: async ({ now }) => {
    const r = rigaParts(now);
    if (r.wd !== "Mon" || r.h * 60 + r.m < 8 * 60 + 20 || !(await on())) return [];
    return [{ key: now.toISOString().slice(0, 10) }];
  },
  runHit: async ({ now }) => {
    const { sendWeeklyProtectReport } = await import("./report");
    const r = await sendWeeklyProtectReport(now);
    return { status: "succeeded", steps: [{ action: "report", status: "ok", output: r }] };
  },
});

defineRule({
  key: "ads.protect.maintenance", title: "Защита бюджета: сроки хранения и снятие исключений IP", business: null, defaultLevel: 4, maxLevel: 4,
  sweep: async ({ now }) => {
    const r = rigaParts(now);
    if (r.h * 60 + r.m < 3 * 60 + 25) return [];
    // retention runs even with the flag off: collected data must still expire
    return [{ key: now.toISOString().slice(0, 10) }];
  },
  runHit: async ({ now }) => {
    const { pruneHits } = await import("./hits");
    const { proposeDueRemovals, forgetOldExclusions } = await import("./ipx");
    const hits = await pruneHits(now);
    const forgotten = await forgetOldExclusions(now);
    const removals = (await on()) ? await proposeDueRemovals(now) : 0;
    return { status: "succeeded", steps: [{ action: "retention", status: "ok", output: { ...hits, forgotten, removals } }] };
  },
});
