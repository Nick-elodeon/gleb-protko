/**
 * M4-3 detector (pure): thresholds, the minimum of 20 clicks, the lead delay, «0 заявок» without confirmed tracking, learning / brand /
 * whitelist never paused, overspend and repeat IPs only next to other signs, CGNAT (/24) never counted, modes and limits, pacing G5/G6/B1.
 */
import { describe, it, expect } from "vitest";
import { computeSignals, countingSignals, type SignalInput } from "@/lib/ads/protect/signals";
import { evaluateLevel, effectiveMode, decideOutcome, exemption, limitBlocker, autoModeBlocker, cheaperCuts, isBrandName, pacingAlerts, lossEstimate, WATCH_TRACKING } from "@/lib/ads/protect/levels";
import { campaignNumbers, completeHours, judgeCampaign, type CampaignFacts } from "@/lib/ads/protect/sweep";
import { DEFAULT_THRESHOLDS } from "@/lib/ads/protect/thresholds";

const hist = (n = 14, o: Partial<{ clicks: number; spend: number; leads: number; invalid: number }> = {}) =>
  Array.from({ length: n }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, "0")}`, spendCents: o.spend ?? 3000, clicks: o.clicks ?? 25, impressions: 600, invalidClicks: o.invalid ?? 1, leads: o.leads ?? 1 }));
const attack = (o: Partial<SignalInput> = {}): SignalInput => ({
  platform: "google", clicks24: 140, spend24Cents: 6500, impressions24: 1500, nightClicks24: 90, nightShareBase: 0.05, spendDayCents: 6500, hoursElapsed: 20, dailyBudgetCents: 3000,
  history: hist(30), leads24: 0, invalid24: 40, outsideGeoClicks: null, hits: { clickVisits: 60, ipRepeats: [{ hash: "h1", clicks: 9 }, { hash: "h2", clicks: 4 }], timedVisits: 30, shortVisits: 25 }, active: true, ...o,
});
const lvl = (signals: ReturnType<typeof computeSignals>, o: Partial<Parameters<typeof evaluateLevel>[0]> = {}) =>
  evaluateLevel({ signals, clicksWindow: 140, spendWindowCents: 2500, spendDayCents: 6500, spendForLeadsCents: 6000, dailyBudgetCents: 3000, cplTargetCents: 800, leads: 0, trust: "business", ...o });

describe("signals", () => {
  it("an attack lights S1, S2, S3, S4, S7, S8, S9", () => {
    const on = computeSignals(attack()).filter((s) => s.on).map((s) => s.code);
    expect(on).toEqual(expect.arrayContaining(["S1", "S2", "S3", "S4", "S7", "S8", "S9"]));
  });
  it("Meta gets only S1, S4, S5, S9, S10, S11", () => {
    expect(computeSignals(attack({ platform: "meta" })).map((s) => s.code)).toEqual(["S1", "S4", "S5", "S9", "S10", "S11"]);
  });
  it("no site log → site signs are «unavailable», never on", () => {
    const s = computeSignals(attack({ hits: null }));
    for (const c of ["S2", "S3", "S7"]) { const x = s.find((y) => y.code === c)!; expect(x.on).toBe(false); expect(x.unavailable).toMatch(/журнала/); }
  });
  it("before the LIA there are no IPs: S2 unavailable", () => {
    const x = computeSignals(attack({ hits: { clickVisits: 60, ipRepeats: null, timedVisits: 0, shortVisits: 0 } })).find((y) => y.code === "S2")!;
    expect(x.on).toBe(false);
    expect(x.unavailable).toMatch(/законного интереса/);
  });
  it("S2 counts an EXACT IP only: a busy mobile /24 (many hashes with 1–2 clicks each) is not a sign", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ hash: `cgnat${i}`, clicks: i % 2 ? 2 : 1 }));
    expect(computeSignals(attack({ hits: { clickVisits: 60, ipRepeats: many, timedVisits: 0, shortVisits: 0 } })).find((y) => y.code === "S2")!.on).toBe(false);
  });
  it("S2 and S9 never count alone", () => {
    const only = (codes: string[]) => [{ code: "S2", on: codes.includes("S2"), value: 1, threshold: 1, text: "" }, { code: "S9", on: codes.includes("S9"), value: 1, threshold: 1, text: "" }, { code: "S4", on: codes.includes("S4"), value: 1, threshold: 1, text: "" }] as never;
    expect(countingSignals(only(["S2", "S9"]))).toEqual([]);
    expect(countingSignals(only(["S2", "S9", "S4"]))).toEqual(["S2", "S9", "S4"]);
  });
  it("S10: no impressions while active (delivery), even below 20 clicks", () => {
    const s = computeSignals(attack({ clicks24: 0, impressions24: 0, spend24Cents: 0, spendDayCents: 0, hits: null }));
    expect(s.find((x) => x.code === "S10")!.on).toBe(true);
    expect(lvl(s, { clicksWindow: 0 }).level).toBe("attention");
  });
});

describe("levels", () => {
  it("autopause: 0 leads, day spend ≥ k × CPL, ≥ 3 signs", () => {
    expect(lvl(computeSignals(attack())).level).toBe("autopause");
  });
  it("< 20 clicks → «Наблюдаем», whatever the signs", () => {
    const r = lvl(computeSignals(attack()), { clicksWindow: 19 });
    expect(r.level).toBe("observe");
  });
  it("a lead in the window → no alarm, no autopause", () => {
    expect(["attention"]).toContain(lvl(computeSignals(attack({ leads24: 1 })), { leads: 1 }).level);
  });
  it("lead delay: the spend before the lag is below k × CPL → «0 заявок» is not judged", () => {
    const r = lvl(computeSignals(attack()), { spendForLeadsCents: 2000 });
    expect(r.zeroLeads).toBe("unknown");
    expect(r.level).toBe("attention");
  });
  it("tracking not confirmed (before M6) → «0 заявок» is never a sign, only «Наблюдаем»-text and attention", () => {
    const r = lvl(computeSignals(attack({ leads24: null })), { trust: "unknown" });
    expect(r.level).toBe("attention");
    expect(r.watch).toBe(WATCH_TRACKING);
  });
  it("no CPL target → no alarm", () => {
    expect(lvl(computeSignals(attack()), { cplTargetCents: null }).level).toBe("attention");
  });
  it("alarm: 6 h ≥ 40 % of the day budget and 2 signs", () => {
    const s = computeSignals(attack({ hits: null, invalid24: 1, nightClicks24: 5 }));
    // S1 + S9 on, nothing else
    expect(countingSignals(s).length).toBe(2);
    expect(lvl(s).level).toBe("alarm");
    expect(lvl(s, { spendWindowCents: 1000 }).level).toBe("attention");
  });
  it("loss estimate is capped by 2× the budget", () => {
    expect(lossEstimate({ spendWindowCents: 6000, windowH: 6, hoursLeft: 10, dailyBudgetCents: 3000, spendDayCents: 5000 })).toBe(1000);
  });
});

describe("modes and outcomes", () => {
  it("default «только уведомлять»: autopause level → notify only", () => {
    expect(decideOutcome({ level: "autopause", mode: "alert", exempt: null, limit: null }).outcome).toBe("notify");
  });
  it("calibration degrades every mode to notify; auto needs 14 green days and process level 4", () => {
    expect(effectiveMode({ mode: "auto", processLevel: 4, calibrating: true, trackingGreen14: true }).mode).toBe("alert");
    expect(effectiveMode({ mode: "auto", processLevel: 4, calibrating: false, trackingGreen14: false }).mode).toBe("propose");
    expect(effectiveMode({ mode: "auto", processLevel: 1, calibrating: false, trackingGreen14: true }).mode).toBe("alert");
    expect(effectiveMode({ mode: "auto", processLevel: 3, calibrating: false, trackingGreen14: true }).mode).toBe("propose");
    expect(effectiveMode({ mode: "auto", processLevel: 4, calibrating: false, trackingGreen14: true }).mode).toBe("auto");
    expect(autoModeBlocker({ calibrating: true, calibrationUntil: null, trackingGreen14: true, processLevel: 4 })).toMatch(/калибровки/);
    expect(autoModeBlocker({ calibrating: false, calibrationUntil: null, trackingGreen14: false, processLevel: 4 })).toMatch(/14 дней/);
  });
  it("learning, brand, «не трогать», whitelisted period are never paused", () => {
    for (const ex of [exemption({ learning: true, brand: false, doNotTouch: false, whitelistedPeriod: null, whitelistedCampaign: false }), exemption({ learning: false, brand: true, doNotTouch: false, whitelistedPeriod: null, whitelistedCampaign: false }), exemption({ learning: false, brand: false, doNotTouch: false, whitelistedPeriod: "Чёрная пятница", whitelistedCampaign: false })]) {
      expect(decideOutcome({ level: "autopause", mode: "auto", exempt: ex, limit: null }).outcome).toBe("notify");
    }
    expect(isBrandName("prc_google_search_brand_lv")).toBe(true);
    expect(isBrandName("hs_google_search_curtains")).toBe(false);
  });
  it("limits 1 a day / 3 a week / 2 per business → a proposal instead", () => {
    expect(limitBlocker({ campaignDay: 1, campaignWeek: 1, businessDay: 1 })).toMatch(/сегодня/);
    expect(limitBlocker({ campaignDay: 0, campaignWeek: 3, businessDay: 0 })).toMatch(/неделю/);
    expect(limitBlocker({ campaignDay: 0, campaignWeek: 0, businessDay: 2 })).toMatch(/по бизнесу/);
    expect(decideOutcome({ level: "autopause", mode: "auto", exempt: null, limit: "x" }).outcome).toBe("propose");
  });
  it("the pause is the last of the cheaper cuts", () => {
    const c = cheaperCuts({ platform: "google", signals: computeSignals(attack()), pmax: false });
    expect(c[0]).toMatch(/IP/);
    expect(c[c.length - 1]).toMatch(/паузу/);
    expect(cheaperCuts({ platform: "google", signals: computeSignals(attack()), pmax: true }).join()).not.toMatch(/IP/);
  });
});

describe("hourly window of a campaign", () => {
  const facts = (hours: CampaignFacts["hours"], o: Partial<CampaignFacts> = {}): CampaignFacts => ({
    obj: { platform: "google", status: "ENABLED", name: "c", externalId: "1" } as never, tz: "Europe/Riga", dailyBudgetCents: 3000, learning: false, hours,
    days: [], invalidByDay: new Map(), leads: { trust: "business", leads24: 0, byDay: new Map() }, ...o,
  });
  it("uses only complete hours with the Google delay of 3 h", () => {
    const now = new Date("2026-11-18T12:30:00Z"); // 14:30 Riga
    const h = completeHours(now, "Europe/Riga", "google", 24);
    expect(h[h.length - 1]).toMatchObject({ date: "2026-11-18", hour: 10 }); // 09:00–10:00 UTC = 11:00 Riga → last complete 10:00–11:00
    const rows = h.map((k) => ({ date: k.date, hour: k.hour, spendCents: 100, clicks: 2, impressions: 10, invalidClicks: 0, conversions: 0 }));
    const n = campaignNumbers(facts([...rows, { date: "2026-11-18", hour: 13, spendCents: 9999, clicks: 99, impressions: 1, invalidClicks: 0, conversions: 0 }]), now, DEFAULT_THRESHOLDS);
    expect(n.clicks24).toBe(48); // the incomplete 13:00 hour is not counted
    expect(n.spend6).toBe(600);
  });
  it("evidence carries «данные до» and the hourly mini chart", () => {
    const now = new Date("2026-11-18T12:30:00Z");
    const v = judgeCampaign(facts([]), now, DEFAULT_THRESHOLDS, 800, null);
    expect(v.level).toBe("observe");
    expect(v.evidence.dataUntil).toBe("2026-11-18T09:00:00.000Z");
    expect(v.evidence.hours).toHaveLength(24);
  });
});

describe("pacing G5 / G6 / B1 (`10` §2.8)", () => {
  it("under-spend 3 days, overrun, critical before the 10th", () => {
    const base = { budgetCents: 70_000, spentToDateCents: 20_000, planToDateCents: 20_000, last3Cents: 6_000, plan3Cents: 7_000, runRate7Cents: 2_300, daysLeft: 20, dayOfMonth: 10, daysInMonth: 30 };
    expect(pacingAlerts(base)).toEqual([]);
    expect(pacingAlerts({ ...base, last3Cents: 3_000 }).map((a) => a.code)).toEqual(["G5"]);
    expect(pacingAlerts({ ...base, spentToDateCents: 23_000 }).map((a) => a.code)).toContain("G6");
    expect(pacingAlerts({ ...base, dayOfMonth: 8, spentToDateCents: 45_000 }).find((a) => a.code === "B1")!.critical).toBe(true);
    expect(pacingAlerts({ ...base, budgetCents: null })).toEqual([]);
  });
});
