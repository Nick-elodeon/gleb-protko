/** M5-4: K1/K2 detection over day clusters (pure): thresholds, dedupe key, no conclusions on thin data. */
import { describe, it, expect } from "vitest";
import { detectEvents, weekKey, type DayCluster } from "@/lib/competitors/events";

const TODAY = "2026-11-18";
const day = (n: number) => new Date(Date.UTC(2026, 10, 18 - n)).toISOString().slice(0, 10);
const mk = (n: number, ads: Record<string, number>, usAds = 1, snapshots = 3): DayCluster => ({ day: day(n), cluster: "ice", snapshots, ads, usAds });
const ctx = { today: TODAY, competitors: new Map([["miers.lv", { id: "c1", name: "Miers" }]]), campaignActive: true as boolean | null };
const range = (from: number, to: number, f: (n: number) => DayCluster) => Array.from({ length: to - from + 1 }, (_, i) => f(from + i));

describe("K1", () => {
  it("a new advertiser: absent in the base weeks, present 3+ of 7 days", () => {
    const rows = [...range(7, 20, () => ({ ...mk(0, {}), day: "" })).map((r, i) => ({ ...r, day: day(7 + i) })), ...range(0, 6, (n) => mk(n, n < 4 ? { "miers.lv": 3 } : {}))];
    const r = detectEvents(rows, ctx);
    const e = r.events.find((x) => x.kind === "new_advertiser")!;
    expect(e).toBeTruthy(); expect(e.ruleKey).toBe("K1"); expect(e.notify).toBe(true); expect(e.name).toBe("Miers"); expect(e.competitorId).toBe("c1");
    expect(e.dedupeKey).toBe(`new_advertiser:ice:miers.lv:${weekKey(TODAY)}`);
  });
  it("less than a week of snapshots gives no event, only a «watching» note", () => {
    const r = detectEvents(range(0, 1, (n) => mk(n, { "miers.lv": 3 }, 1, 2)), ctx);
    expect(r.events).toEqual([]); expect(r.watches.length).toBe(1);
  });
  it("an advertiser that was already there and is steady is not news", () => {
    const rows = range(0, 20, (n) => mk(n, { "miers.lv": 3 }));
    expect(detectEvents(rows, ctx).events.filter((e) => e.ruleKey === "K1")).toEqual([]);
  });
  it("a share jump of 30+ points (to 50%+) is «advertiser_up»", () => {
    const rows = [...range(7, 20, (n) => mk(n, n % 4 === 0 ? { "miers.lv": 3 } : {})), ...range(0, 6, (n) => mk(n, n < 5 ? { "miers.lv": 3 } : {}))];
    expect(detectEvents(rows, ctx).events.some((e) => e.kind === "advertiser_up")).toBe(true);
  });
});

describe("K2", () => {
  it("our ads gone for 2 days while the campaign is on", () => {
    const rows = [...range(2, 9, (n) => mk(n, {}, 1)), mk(1, {}, 0), mk(0, {}, 0)];
    const e = detectEvents(rows, ctx).events.find((x) => x.kind === "our_gone")!;
    expect(e.ruleKey).toBe("K2"); expect(e.notify).toBe(true); expect(e.text).toMatch(/кампания включена/);
  });
  it("no claim when the campaign is known to be off", () => {
    const rows = [...range(2, 9, (n) => mk(n, {}, 1)), mk(1, {}, 0), mk(0, {}, 0)];
    expect(detectEvents(rows, { ...ctx, campaignActive: false }).events.some((x) => x.kind === "our_gone")).toBe(false);
  });
  it("a competitor gone for 2 days is a card, not a Telegram message", () => {
    const rows = [...range(2, 9, (n) => mk(n, { "miers.lv": 3 })), mk(1, {}), mk(0, {})];
    const e = detectEvents(rows, ctx).events.find((x) => x.kind === "competitor_gone")!;
    expect(e).toBeTruthy(); expect(e.notify).toBe(false);
  });
  it("one day with no ads is noise", () => {
    const rows = [...range(1, 9, (n) => mk(n, { "miers.lv": 3 })), mk(0, {})];
    expect(detectEvents(rows, ctx).events.some((x) => x.kind === "competitor_gone")).toBe(false);
  });
});
