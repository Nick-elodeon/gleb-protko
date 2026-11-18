import { describe, it, expect } from "vitest";
import { GOOGLE_RULES } from "@/lib/marketing/rules/google";
import type { GoogleRuleInput, GoogleTermInput } from "@/lib/marketing/cards/types";
import { campaign, input, rows, crm } from "./helpers/cards";

const rule = (k: string) => GOOGLE_RULES.find((r) => r.key === k)!;
const run = (k: string, i = input()) => { const r = rule(k); return r.evaluate(i, r.defaults); };
const G = (o: Partial<GoogleRuleInput> = {}): GoogleRuleInput => ({ terms: [], campaigns: [], ads: [], hours: [], dataDays: 60, autoApply: null, ignoredRecommendations: [], ...o });
const term = (o: Partial<GoogleTermInput> = {}): GoogleTermInput => ({ term: "ванна купить", campaignId: "g1", campaignName: "PRC | Search", matchedKeyword: "ледяная ванна", clicks: 0, costCents: 0, conversions: 0, crmLeads: 0, impressions: 10, label: null, reason: null, added: false, ...o });
const gc = (o = {}) => campaign({ platform: "google", id: "g1", name: "PRC | Search", ...o });

describe("Google rules: shape", () => {
  it("A1-A7 and G11 exist; with no Google data every rule is silent", () => {
    expect(GOOGLE_RULES.map((r) => r.key)).toEqual(["A1", "A2", "A3", "A4", "A5", "A6", "A7", "G11"]);
    for (const r of GOOGLE_RULES) expect(r.evaluate(input(), r.defaults)).toEqual({ cards: [], watches: [] });
  });
  it("no rule ever proposes an action of kind that writes to the cabinet automatically", () => {
    const i = input({ campaigns: [gc({ days: rows(14, 1, { spendCents: 1000 }) })], google: G({ terms: [term({ clicks: 20, costCents: 4000 })] }) });
    for (const r of GOOGLE_RULES) for (const c of r.evaluate(i, r.defaults).cards) expect(c.proposal.kind).not.toBe("apply");
  });
});

describe("A1 minus word by money", () => {
  const base = (t: Partial<GoogleTermInput>, dataDays = 60) => input({ campaigns: [gc()], google: G({ terms: [term(t)], dataDays }) });
  it("15 clicks without leads -> card; 14 clicks -> none", () => {
    expect(run("A1", base({ clicks: 15, costCents: 500 })).cards).toHaveLength(1);
    expect(run("A1", base({ clicks: 14, costCents: 500 })).cards).toHaveLength(0);
  });
  it("cost 1.5 x target (1500 of 1000 target) -> card; 1499 -> none", () => {
    expect(run("A1", base({ clicks: 3, costCents: 1500 })).cards).toHaveLength(1);
    expect(run("A1", base({ clicks: 3, costCents: 1499 })).cards).toHaveLength(0);
  });
  it("a CRM lead, a Google conversion, a human-relevant label or an already added negative remove the term", () => {
    for (const o of [{ crmLeads: 1 }, { conversions: 1 }, { label: "relevant" as const }, { added: true }]) expect(run("A1", base({ clicks: 30, costCents: 9000, ...o })).cards).toHaveLength(0);
  });
  it("under 30 days of data: only a watch line", () => {
    const r = run("A1", base({ clicks: 30, costCents: 9000 }, 12));
    expect(r.cards).toHaveLength(0); expect(r.watches).toHaveLength(1);
  });
  it("the card is a check with a money effect and a manual action", () => {
    const [c] = run("A1", base({ clicks: 30, costCents: 9000 })).cards;
    expect(c.proposal.kind).toBe("check"); expect(c.moneyEffect!.highCents).toBe(9000); expect(c.objectPlatform).toBe("google");
  });
});

describe("A2 harmful term", () => {
  it("only terms labelled irrelevant (and not yet negated) make a card", () => {
    const i = input({ campaigns: [gc()], google: G({ terms: [term({ label: "irrelevant", reason: "DIY", costCents: 700, clicks: 3 }), term({ term: "x", label: "unsure" }), term({ term: "y", label: "irrelevant", added: true })] }) });
    const r = run("A2", i);
    expect(r.cards).toHaveLength(1); expect(r.cards[0].observation).toContain("DIY");
  });
});

describe("A3 budget", () => {
  const mk = (lost: number, days14 = 14, leads = 2) => input({
    campaigns: [gc({ days: rows(14, 1, { spendCents: 100, clicks: 10 }), crmLeads: crm(14, 1, leads ? 1 : 0).slice(0, leads) })],
    google: G({ campaigns: [{ id: "g1", name: "PRC | Search", channelType: "SEARCH", bidStrategy: "MANUAL_CPC", conversions30d: 5, days14, spend14Cents: 14000, budgetLostIs14: lost, rankLostIs14: 0.1, broadKeywords: 0 }] }),
  });
  it("lost 21 % with cost per lead in target -> card; exactly 20 % -> none", () => {
    expect(run("A3", mk(0.21)).cards).toHaveLength(1);
    expect(run("A3", mk(0.2)).cards).toHaveLength(0);
  });
  it("less than 14 days of campaign data, or no CRM leads -> none", () => {
    expect(run("A3", mk(0.5, 13)).cards).toHaveLength(0);
    expect(run("A3", mk(0.5, 14, 0)).cards).toHaveLength(0);
  });
});
