/**
 * Approvals — contract of package 2B (WAVE2-BRIEF). Consumers (2A engine, 2C autopilot, 2D bot) import only from here.
 *
 *   requestApproval(tx, {kind, entity, title, payload, risk, amountCents?, requestedBy}) → ApprovalResult
 *   decideApproval(tx, id, 'approve'|'reject', actor, comment?, opts?)                   → DecideResult  (outcome: approved|rejected|expired|stale)
 *   batchApprove(tx, ids, actor)                                                          → BatchResult   («Утвердить зелёные»)
 *
 * The three take the caller's transaction (`withTx`). After the commit: `deliverMany(result.notificationIds)` and, for a
 * decision, `settleApproval(id)` (batches wait 10 min; the sweep `sweepApprovals()` does it for everyone). Buttons of the
 * web and Telegram use the one-call wrappers `decide()` / `decideBatch()`.
 *
 * Events written (domain_events): approval.requested, approval.decided {decision, via}, approval.expired.
 */
import "./registry";
import "./entity";

export type {
  ApprovalKind, RequestApprovalInput, ApprovalResult, DecideOptions, DecideOutcome, DecideResult, BatchResult, SnoozePreset,
  Approval, ApprovalCheck, ApprovalRisk, ApprovalStatus, ApprovalVia,
} from "./types";
export { KNOWN_KINDS } from "./types";
export {
  requestApproval, decideApproval, batchApprove, cancelBatch, cancelApproval, redoApproval, supersedeForRevision, snoozeApproval, snoozeUntil, handOverApproval,
  settleApproval, retryApproval, assertMayHandle, expireApprovals, sweepApprovals, decide, decideBatch, handoverCandidates, batchBlocker, isStale, currentVersion,
} from "./service";
export { registerKind, kindSpec, type KindSpec } from "./registry";
export { getApprovalPolicy, setApprovalPolicy, canDecide, holdsAuthority, delegateAllows, APPROVAL_POLICY_DEFAULTS, type ApprovalPolicy, type Delegate } from "./policy";
export { gateQuoteSend, gateCampaignSend, gateAmount, requiresApproval, describeFor } from "./build";
export { ensurePostApproval, closePostApproval, syncPostApprovals } from "./posts";
export { approvalViews, pendingApprovalsFor, pendingApprovalCount, decidedApprovals, expiredApprovals, sortApprovals, openBatches, failureItems, type ApprovalView, type FailureItem } from "./views";
