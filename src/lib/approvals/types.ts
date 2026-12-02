/** Approvals: shared types (wave 2B). The runtime contract is `./index.ts`. */
import type { Approval, ApprovalCheck, ApprovalRisk, ApprovalStatus, ApprovalVia, Business } from "@/lib/db/schema";

export type { Approval, ApprovalCheck, ApprovalRisk, ApprovalStatus, ApprovalVia };

export const KNOWN_KINDS = [
  "post.publish", "quote.send", "discount", "campaign.send", "expense", "refund",
  "rule.level_change", "lab.hypotheses", "lab.launch", "lab.report", "lab.decision", "ai.apply", "outbox.send",
  // wave 5 (package A)
  "content.plan", "content.lesson", "content.connect", "ads.hypothesis",
  // wave 5 (package 5A)
  "message.send", "quote.draft",
  // wave 5 (package E): owner only, step-up, never batch/Telegram
  "data.delete", "data.retention",
  // wave 6 (package 6B): owner only
  "month.close",
  // M3-1: cabinet actions (src/lib/ads/actions/kinds.ts); only ads.pause has Telegram buttons, none goes into a batch
  "ads.pause", "ads.resume", "ads.budget", "ads.negative", "ads.keyword", "ads.revert",
  // M4: budget protection
  "ads.ip_exclude", "ads.autopause_confirm", "ads.emergency_stop",
  // запуск рекламы из панели: создать на паузе, затем включить (owner, web + 2FA)
  "ads.create", "ads.launch",
] as const;
/** Known kinds plus any `domain.action` string a later package introduces. */
export type ApprovalKind = (typeof KNOWN_KINDS)[number] | `${string}.${string}`;

export type RequestApprovalInput = {
  kind: ApprovalKind;
  /** The object the approval is about; null for approvals without an object. */
  entity: { type: string; id: string } | null;
  title: string;
  /** What will be applied after «approve». */
  payload: Record<string, unknown>;
  risk: ApprovalRisk;
  amountCents?: number | null;
  /** User id of the author (they cannot decide it themselves); null for AI/automation. */
  requestedBy: string | null;
  business?: Business | null;
  summary?: string;
  preview?: Record<string, unknown>;
  checks?: ApprovalCheck[];
  why?: string;
  reversible?: boolean;
  /** Default: now + settings.approvals.default_expiry_days. */
  expiresAt?: Date;
  assigneeUserId?: string | null;
  assigneeRole?: string | null;
  /** Same key twice → the existing approval is returned. */
  dedupeKey?: string;
  aiRunId?: string | null;
  runId?: string | null;
  /** Overrides the fingerprint of the object (default: computed by the kind's spec). */
  entityVersion?: string | null;
  /** false: do not notify approvers (the object has its own channel, e.g. the Telegram post preview). */
  notify?: boolean;
  now?: Date;
};

/** Everything a service returns: the row plus notification ids to hand to `deliverMany()` after the commit. */
export type ApprovalResult = Approval & { notificationIds: string[] };

export type DecideOptions = {
  via?: ApprovalVia;
  /** Approver's edits to `payload` (only keys of `spec.editable`). */
  editedPayload?: Record<string, unknown>;
  reason?: string;
  now?: Date;
};

/** `approved`/`rejected` — done; `expired` — the term ran out (nothing executes); `stale` — the object changed, redo it. */
export type DecideOutcome = "approved" | "rejected" | "expired" | "stale";
export type DecideResult = ApprovalResult & { outcome: DecideOutcome };

export type BatchResult = {
  batchKey: string | null;
  /** Execution starts after this moment; until then «Отменить пакет» works. */
  undoUntil: Date | null;
  approved: Approval[];
  skipped: { id: string; reason: string }[];
  notificationIds: string[];
};

export type SnoozePreset = "tomorrow" | "monday" | { until: Date };
