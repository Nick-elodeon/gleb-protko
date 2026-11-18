/**
 * Guards of the card rules (M0-10 / M1-5, `13` P0-3 / P1-7): «0 заявок» is only believed where the attribution is trustworthy.
 *   confirmed      the owner switched «трекинг подтверждён» on for the campaign (`marketing_tracking_confirmations`);
 *   deterministic  the campaign has Lead Ads deals (form id = proof) in the CRM;
 *   unconfirmed    everything else (site on Tilda, calls, messengers without a referral).
 * G2, G3 and CT2 (and «0 заявок» of the budget protection, M4) act on confirmed/deterministic campaigns; on a business with a green
 * tracking health they act everywhere; otherwise the object is only watched: «Наблюдаем: трекинг не подтверждён».
 */
import type { HealthLevel } from "../../tracking/health";

export type TrackingState = "confirmed" | "deterministic" | "unconfirmed";
/** Rules that conclude from «no leads» or «expensive leads» in the CRM. */
export const GUARDED_RULES = ["G2", "G3", "CT2", "A1"] as const;
export const isGuarded = (ruleKey: string): boolean => (GUARDED_RULES as readonly string[]).includes(ruleKey);

export const UNCONFIRMED_TEXT = "Наблюдаем: трекинг не подтверждён (заявки с сайта и из мессенджеров могут не доходить до CRM с меткой рекламы).";

export type GuardResult = { allowed: true } | { allowed: false; watch: string };

export function guardDecision(ruleKey: string, state: TrackingState, businessLevel: HealthLevel): GuardResult {
  if (!isGuarded(ruleKey)) return { allowed: true };
  if (state === "confirmed" || state === "deterministic") return { allowed: true };
  if (businessLevel === "green") return { allowed: true };
  return { allowed: false, watch: UNCONFIRMED_TEXT };
}

/** How sure the card is: confirmed by the owner → high; deterministic or green business → medium. */
export function guardConfidence(state: TrackingState, businessLevel: HealthLevel): "high" | "medium" | "low" {
  if (state === "confirmed") return "high";
  if (state === "deterministic" || businessLevel === "green") return "medium";
  return "low";
}
