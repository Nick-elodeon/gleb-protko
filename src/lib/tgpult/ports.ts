/**
 * Ports to services of other wave-2 packages that may not be merged yet (the merge order is 2A → 2B → 2C → 2D, so the
 * wiring lives in `wiring.ts` and is switched on by the integrator; tests install fakes). The bot contains no business
 * logic: it asks a port, checks `can()` and renders the answer. Without a port the bot says honestly that the feature is
 * not connected. See docs/council/requests-w2.md («2D → 2B/2C/интегратор»).
 */
import type { Session } from "../auth";
import type { DecisionCardModel } from "../contracts";
import type { Business } from "../db/schema";
import type { VacationDraft } from "./state";

// ------------------------------------------------------------------ 2B approvals

export type ApprovalView = {
  id: string;
  /** `post.publish`, `quote.send`, `discount`, `campaign.send`, … */
  kind: string;
  title: string;
  summary?: string | null;
  risk?: "low" | "medium" | "high" | null;
  amountCents: number | null;
  /** Who asked: nobody approves their own request (checked by can('approval.decide')). */
  authorId: string | null;
  business: Business | null;
  status: string;
  /** Link path in the panel; defaults to `/decisions?open=<id>`. */
  href?: string | null;
  /** The kind allows [Одобрить] [Отклонить] in Telegram (2B `kindSpec.telegramButtons`). Unknown → by the kind's name. */
  telegramButtons?: boolean;
  /** Ready lines of the card (03-spec §4.3) when the port knows the reader's session: the same strings as the panel. */
  card?: Pick<DecisionCardModel, "topic" | "source" | "effect" | "undo" | "why" | "yesLabel" | "deadlineLabel" | "type" | "external" | "externalHidden" | "risk" | "manualPrimary">;
};
export type BatchResult = { approved: number; skipped: number; batchKey?: string | null };
export type ApprovalsPort = {
  /** `session` (the reader) lets the port add `card`: the lines of the panel's card. Without it only the plain fields come. */
  get(id: string, session?: Session): Promise<ApprovalView | null>;
  /** `decideApproval(tx, id, decision, actor, comment)` in a transaction; audit and `decided_via='telegram'` are written by the service. Returns a short answer. */
  decide(session: Session, id: string, decision: "approve" | "reject", opts: { via: "telegram"; comment?: string | null; reason?: string; editedPayload?: Record<string, unknown> }): Promise<string>;
  /** A wish added AFTER the decision («Да» or «Нет» was already pressed): goes to the same place as a comment given with the decision. */
  addComment?(session: Session, id: string, text: string, via: "telegram"): Promise<"added" | "none">;
  /** The live `post.publish` approval of a post (created when missing), so the old post buttons go through the same decision path. */
  forPost?(postId: string): Promise<string | null>;
  /** Green (low-risk, ≥10 min old) approvals the user may decide. */
  listGreen(session: Session): Promise<ApprovalView[]>;
  batchApprove(session: Session, ids: string[], opts: { via: "telegram" }): Promise<BatchResult>;
  /** «Отменить пакет» (10 min). */
  undoBatch?(session: Session, batchKey: string): Promise<number>;
};

// ------------------------------------------------------------------ 2C digest

export type DigestKind = "daily" | "evening" | "weekly";
export type DigestFacts = { lines: string[] };
export type DigestPort = {
  /** `digest(kind, business, audience)` of 2C: a deterministic fact list (the same numbers as the panel). */
  build(kind: DigestKind, session: Session): Promise<DigestFacts | null>;
};

// ------------------------------------------------------------------ 2B/2C vacation

export type VacationPort = {
  /** Pause of outbound messages and/or the approvals delegate for a period (`settings.approvals.delegate`). Returns a short answer. */
  apply(session: Session, draft: VacationDraft): Promise<string>;
};

type Ports = { approvals: ApprovalsPort | null; digest: DigestPort | null; vacation: VacationPort | null };
const ports: Ports = { approvals: null, digest: null, vacation: null };

export const approvalsPort = () => ports.approvals;
export const digestPort = () => ports.digest;
export const vacationPort = () => ports.vacation;
export function setApprovalsPort(p: ApprovalsPort | null) { ports.approvals = p; }
export function setDigestPort(p: DigestPort | null) { ports.digest = p; }
export function setVacationPort(p: VacationPort | null) { ports.vacation = p; }
