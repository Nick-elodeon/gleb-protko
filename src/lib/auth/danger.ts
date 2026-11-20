/**
 * Marketing actions that can raise spend or hand out ad tokens (critic P0-4, P0-5, P1-3). One list for the web, the approvals
 * service and the Telegram pult:
 *   - approving them needs 2FA turned on and a fresh step-up, on the site only (never from Telegram, never in a green batch);
 *   - anything that brings spend back (resume / revert / restore / unpause / enable / budget or bid up) is «Открыть в панели» in
 *     Telegram, whatever its kind prefix.
 * Pausing (and «keep paused») stays allowed from Telegram and without 2FA: it only lowers spend, and in an emergency speed wins.
 */
const MARKETING = /^(?:ads|mkt)\./;
const SAFE_IN_TELEGRAM = /\.(?:pause|autopause_confirm|keep_paused|stop)$/;
/** Ads kinds that only write inside the panel (a hypothesis card, a lesson): no platform mutation, no money. */
const PANEL_ONLY = /^ads\.(?:hypothesis|lesson|report|note)$/;
const SPEND_BACK = /(?:^|[._])(?:resume|revert|restore|unpause|enable|reactivate|budget_up|bid_up|increase)(?:$|[._])/i;

/** Any marketing kind that acts on an ad platform (pauses included); panel-only cards such as `ads.hypothesis` are not. */
export const isMarketingKind = (kind: string | null | undefined): boolean => !!kind && MARKETING.test(kind) && !PANEL_ONLY.test(kind);

/** A marketing kind whose approval must happen on the site with 2FA (everything ads./mkt. except pauses). */
export const marketingNeeds2fa = (kind: string | null | undefined): boolean => !!kind && MARKETING.test(kind) && !SAFE_IN_TELEGRAM.test(kind) && !PANEL_ONLY.test(kind);

/**
 * S1: a change of an autopilot level (`rule.level_change`: it may give the system a right to act outward) needs 2FA turned on and a
 * fresh step-up, on the site only. (`data.delete` / `data.retention` have their own step-up branch in the approvals route.)
 */
const SENSITIVE_DECISION = /^rule\.level_change$/;
export const decisionNeeds2fa = (kind: string | null | undefined): boolean => !!kind && (marketingNeeds2fa(kind) || SENSITIVE_DECISION.test(kind));

/** Kinds Telegram may only open, never execute: dangerous marketing kinds and anything that resumes spend. */
export const telegramOpenOnly = (kind: string | null | undefined): boolean => !!kind && (marketingNeeds2fa(kind) || SPEND_BACK.test(kind));
