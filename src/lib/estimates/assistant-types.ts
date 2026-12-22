/**
 * «Помощник сметы» — the API contract (owner 15.12): one assistant instead of «Смета из описания» (Добавить / Заменить) and
 * «Что не так?». The person writes in free form what to fill, add, remove or change (a photo of a sketch may be attached); the
 * server answers with a PROPOSAL («было → стало» and the totals) that changes nothing until «Применить». A general correction
 * also carries a short rule: «Запомнить для всех смет» turns it into an estimate lesson. The chat history is kept per estimate.
 *
 * Endpoints (POST /api/estimates/[id], estimate writers only):
 *   {action:"assistant", text, images?, rev}                → AssistantProposeResponse   (never saves the estimate)
 *   {action:"assistant_apply", proposalId, rev, remember?} → AssistantApplyResponse     (409 + RU `error` when it no longer fits)
 *   {action:"assistant_dismiss", proposalId}               → AssistantHistoryResponse
 *   {action:"assistant_history"}                           → AssistantHistoryResponse
 * Photos: POST /api/estimates/[id]/images (multipart `file`, JPG / PNG / WEBP / HEIC ≤ 25 MB) → {image: AssistantImage};
 * GET /api/estimates/[id]/images/[imageId] → the photo (estimate readers). Attachments (photos) of the linked order are accepted
 * as `images` too (their attachment id). Pure types: browser and server.
 */

export type AssistantChange = {
  /** «Окно 1 · Virtuve», «Смета», «Клиент». */
  where: string;
  /** «высота», «Тюль · ткань», «Sliedes KS, balts», «монтаж», «сумма». */
  field: string;
  /** Value before («2,494», «Yildiz 102 · 6,2 × 0,00 € = 0,00 €»); null — it did not exist (added). */
  before: string | null;
  /** Value after; null — removed. */
  after: string | null;
  /** The request did not ask for it (the refill or the assistant did it on the way): shown under «Заодно:». Absent — asked. */
  extra?: boolean;
};

export type AssistantProposalStatus = "proposed" | "applied" | "dismissed";

export type AssistantProposal = {
  id: string;
  /** One line in Russian: what will be done. */
  summary: string;
  changes: AssistantChange[];
  /** Estimate total with discount, cents: now and after «Применить». */
  totalBefore: number;
  totalAfter: number;
  /** A general rule the request states (offered as «Запомнить для всех смет»); null — a one-off edit. */
  rule: { text: string } | null;
  /** What the assistant needs to know to do it (shown under the proposal; the person answers with a new message). */
  questions: string[];
  /** Questions with ready variants from the supplier catalog (buttons: a click sends the answer as the next message). Absent — none. */
  choices?: { question: string; options: string[] }[];
  /**
   * An ambiguous request was done in its most likely way; each text says what to check («Проверьте: взял окно 1 — гостиная»). The
   * proposal is still applied with one click. Absent in proposals made before 16.12.
   */
  checks?: string[];
  /** The estimate revision the proposal was computed for. */
  rev: number;
  status: AssistantProposalStatus;
  /** ISO time. */
  at: string;
  /** The model was not available: the description was read by the simple parser (null — normal). */
  note: string | null;
  /**
   * «Что не так?» classified (16.12): edit — a change of this estimate only; lesson — understanding (→ `rule`); number — a coefficient
   * for new estimates (→ `number`); method — the way of calculating (→ `method`); cannot — no formula can say it (→ `queued`).
   * Absent in proposals made before 16.12.
   */
  kind?: AssistantKind;
  method?: MethodProposal | null;
  number?: NumberProposal | null;
  /** «Ждёт доработки»: the request the owner was told about (id of `estimate_method_requests`) and what the assistant understood. */
  queued?: { id: string; text: string } | null;
};

export type AssistantKind = "edit" | "lesson" | "number" | "method" | "cannot";

/** A changed calculation method proposed by the assistant: never applied by itself («Применить для всех новых смет» / «Только эта смета»). */
export type MethodProposal = {
  /** Registry slot key («curtain.drops»). */
  key: string;
  /** The formula in force and the proposed one, in words. */
  formulaBefore: string;
  formulaAfter: string;
  /** The raw proposed text (as stored). */
  text: string;
  /** Было → стало in words, why. */
  was: string;
  now: string;
  why: string;
  /** This estimate: totals (cents) and the line changes. */
  here: { before: number; after: number; changes: AssistantChange[] } | null;
  /** The last 20 estimates and every golden one: the totals that change. */
  impact: { checked: number; golden: number; goldenChanged: number; failed: number; changed: { id: string; number: number; title: string; golden: boolean; before: number; after: number; handTotal: number }[] };
};

/** A coefficient for new estimates (the existing «Правило для новых смет»: smart:/rules:/price: key). */
export type NumberProposal = { key: string; value: number; current: number | null; where: string };

export type AssistantImage = { id: string; name: string; width: number | null; height: number | null };

/** One turn of the chat: the person's message and the assistant's answer (the proposal). Oldest first, last 30. */
export type AssistantHistoryItem = { id: string; at: string; text: string; images: string[]; status: AssistantProposalStatus; proposal: AssistantProposal; lessonId: string | null };

export type AssistantProposeBody = { action: "assistant"; text: string; images?: string[]; rev: number };
export type AssistantApplyBody = { action: "assistant_apply"; proposalId: string; rev: number; remember?: boolean; defaults?: boolean };
/** A method proposal: «Применить для всех новых смет» (scope all — owner / estimator) or «Только эта смета» (scope this). */
export type AssistantMethodBody = { action: "assistant_method"; proposalId: string; rev: number; scope: "all" | "this" };
export type AssistantDismissBody = { action: "assistant_dismiss"; proposalId: string };
export type AssistantHistoryBody = { action: "assistant_history" };

export type AssistantProposeResponse = { proposal: AssistantProposal; history: AssistantHistoryItem[] };
/** `estimate` — the saved estimate row (as GET /api/estimates/[id] returns it); `lessonId` — the lesson made by `remember`. */
export type AssistantApplyResponse<E = unknown> = { estimate: E; lessonId: string | null; reapplied: boolean; proposal: AssistantProposal; history: AssistantHistoryItem[] };
export type AssistantHistoryResponse = { history: AssistantHistoryItem[] };

export const ASSISTANT_MAX_TEXT = 30000;
export const ASSISTANT_MAX_IMAGES = 4;
export const ASSISTANT_HISTORY = 30;
