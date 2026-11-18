/**
 * Pure part of the card engine (H.3): evaluate every enabled rule → drop what has too little data → suppress → rank → limit.
 * No clock, no database: `runCardsEngine` (store.ts) feeds it and writes `marketing_cards`.
 */
import type { Business } from "../../db/schema";
import { RULES, ruleDefaults } from "../rules/catalog";
import type { Candidate, Evaluation, RuleDef, RuleInput, RuleParams, Watch } from "./types";

export const DEFAULT_LIMIT = 3;
export const MIN_LIMIT = 3, MAX_LIMIT = 5;
export const clampLimit = (n: unknown): number => Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(Number(n)) || DEFAULT_LIMIT));

export type ParamsByRule = Record<string, { params?: RuleParams; enabled?: boolean }>;
export const paramsFor = (rule: RuleDef, over: ParamsByRule): RuleParams => ({ ...ruleDefaults(rule.key), ...(over[rule.key]?.params ?? {}) });

export function evaluateAll(input: RuleInput, over: ParamsByRule = {}): Evaluation {
  const cards: Candidate[] = [], watches: Watch[] = [];
  for (const rule of RULES) {
    if (over[rule.key]?.enabled === false) continue;
    const e = rule.evaluate(input, paramsFor(rule, over));
    cards.push(...e.cards); watches.push(...e.watches);
  }
  // «Мало данных» (G1) wins over every campaign-level conclusion except «нет показов» (G7): no card on a campaign we cannot judge.
  const low = new Set(watches.filter((w) => w.ruleKey === "G1").map((w) => w.objectId));
  const kept = cards.filter((c) => !(low.has(c.objectId) && c.ruleKey !== "G7" && c.ruleKey !== "M1"));
  // one watch per object: the strongest wording first (guards before «мало данных»)
  const seen = new Set<string>(), uniq: Watch[] = [];
  for (const w of [...watches.filter((x) => x.ruleKey !== "G1"), ...watches.filter((x) => x.ruleKey === "G1")]) {
    if (seen.has(w.objectId)) continue; seen.add(w.objectId); uniq.push(w);
  }
  return { cards: kept, watches: uniq };
}

export const dedupeKey = (business: Business | null, c: Pick<Candidate, "ruleKey" | "objectPlatform" | "objectId">) => `${c.ruleKey}:${business ?? "none"}:${c.objectPlatform}:${c.objectId}`;

const CONF = { low: 0.5, medium: 0.8, high: 1 } as const;
/** Euro per month × confidence × urgency (H.1 п.1). */
export function priorityScore(c: Candidate): number {
  const mid = c.moneyEffect ? (c.moneyEffect.lowCents + c.moneyEffect.highCents) / 2 : (c.rankBaseCents ?? 0) * 0.1;
  return Math.round(mid * CONF[c.confidence] * (c.urgency === "urgent" ? 3 : 1)) / 100;
}

export type Suppression = { ruleKey: string; objectId: string; until: Date | null };
export type RecentDecision = { dedupeKey: string; status: "applied" | "dismissed"; decidedAt: Date };
export const QUIET_HOURS_AFTER_CHANGE = 72;

export function isSuppressed(c: Candidate, business: Business | null, sup: Suppression[], recent: RecentDecision[], now: Date): boolean {
  for (const s of sup) {
    if (s.ruleKey !== c.ruleKey || (s.objectId !== "" && s.objectId !== c.objectId)) continue;
    if (!s.until || s.until.getTime() > now.getTime()) return true;
  }
  const key = dedupeKey(business, c);
  return recent.some((r) => r.dedupeKey === key && now.getTime() - r.decidedAt.getTime() < QUIET_HOURS_AFTER_CHANGE * 3_600_000);
}

export type Ranked = { candidate: Candidate; score: number; shown: "active" | "queued"; urgent: boolean };

/** Urgent cards live outside the limit; the rest is cut at `limit` (3 by default, 3–5 in settings), the remainder is the «Очередь». */
export function selectCards(candidates: Candidate[], limit = DEFAULT_LIMIT): Ranked[] {
  const lim = clampLimit(limit);
  const scored = candidates.map((candidate) => ({ candidate, score: priorityScore(candidate), urgent: candidate.urgency === "urgent" }));
  scored.sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.score - a.score || a.candidate.objectName.localeCompare(b.candidate.objectName));
  let n = 0;
  return scored.map((s) => {
    if (s.urgent) return { ...s, shown: "active" as const };
    n++;
    return { ...s, shown: n <= lim ? ("active" as const) : ("queued" as const) };
  });
}
