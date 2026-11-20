import { describe, expect, it } from "vitest";
import { computeAiStatus } from "@/lib/ai/status";
import { aiStatusView } from "@/components/shell/ai-status";
import { LEVEL_HELP } from "@/lib/autopilot/levels";

const base = { connected: true, paused: false, monthlyCents: 2000, spentMonthCents: 310, alertPercent: 80 };

describe("getAiStatus: состояния по контракту AiStatus", () => {
  it("ok: расход и остаток", () => {
    expect(computeAiStatus(base)).toMatchObject({ state: "ok", spentCents: 310, limitCents: 2000, leftPct: 85, since: null });
  });
  it("warn с 80 % лимита", () => {
    expect(computeAiStatus({ ...base, spentMonthCents: 1600 })).toMatchObject({ state: "warn", leftPct: 20 });
    expect(computeAiStatus({ ...base, spentMonthCents: 1500 }).state).toBe("ok");
  });
  it("exhausted при расходе ≥ лимита, остаток 0", () => {
    expect(computeAiStatus({ ...base, spentMonthCents: 2000 })).toMatchObject({ state: "exhausted", leftPct: 0 });
    expect(computeAiStatus({ ...base, spentMonthCents: 2500 })).toMatchObject({ state: "exhausted", leftPct: 0 });
  });
  it("paused со временем паузы", () => {
    expect(computeAiStatus({ ...base, paused: true, pausedSince: "2030-01-16T10:00:00.000Z" })).toMatchObject({ state: "paused", since: "2030-01-16T10:00:00.000Z" });
  });
  it("not_connected важнее паузы и лимита", () => {
    expect(computeAiStatus({ ...base, connected: false, paused: true, spentMonthCents: 5000 }).state).toBe("not_connected");
  });
  it("stopped важнее всего", () => {
    expect(computeAiStatus({ ...base, connected: false, stopped: { since: "2030-01-16T12:02:00.000Z" } })).toMatchObject({ state: "stopped", since: "2030-01-16T12:02:00.000Z" });
  });
  it("лимит 0: без деления на ноль", () => {
    expect(computeAiStatus({ ...base, monthlyCents: 0, spentMonthCents: 0 })).toMatchObject({ state: "ok", leftPct: 100, usedPercent: 0 });
  });
  it("шапка и getAiStatus говорят одно и то же", () => {
    for (const spent of [310, 1700, 2000]) {
      const s = computeAiStatus({ ...base, spentMonthCents: spent });
      const v = aiStatusView({ connected: s.connected, paused: s.paused, monthlyCents: s.limitCents, spentMonthCents: s.spentCents, usedPercent: s.usedPercent, alertPercent: s.alertPercent });
      expect({ ok: "ok", warn: "warn", exhausted: "bad" }[s.state as "ok" | "warn" | "exhausted"]).toBe(v.tone);
    }
  });
});

describe("LEVEL_HELP[4]", () => {
  it("не обещает отмену, которой нет", () => {
    expect(LEVEL_HELP[4]).toBe("Делает сам и пишет в журнал. Уже отправленное сообщение не вернуть.");
    expect(LEVEL_HELP[4]).not.toMatch(/отмен/i);
  });
});
