/**
 * Единая точка записи предложений ИИ и правил (03-spec §7.1): `proposeAction()` → `ai_proposals`.
 *
 *   proposeAction(input)              запись с dedupe_key, проверка жёстких правил Глеба, уровень (тень / карточка / сам)
 *   onApprovalDecided(tx, approval, d) решение Глеба: статус, комментарий, причина, правка (вызывает П3 из approvals/service.ts)
 *   syncProposals(now)                 истёкшие и выполненные карточки → статус предложения; срок проверки результата
 *   cancelProposal(id)                 «Отменить» в окне уровня 4
 *
 * Тексты клиентов и данные здоровья в `facts` не пишем: факты — числа и id (то же правило, что для `ai_runs.input`).
 */
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type {
  AiProposal, AiProposalEffect, AiProposalSource, AiProposalStatus, Approval, Business, ProposalExpected, ReasonCode,
} from "../../db/schema";
import { REASON_CODES } from "../../db/schema";
import type { Tx } from "../../mutate";
import type { RequestApprovalInput } from "../../approvals/types";
import { aiLoopOn } from "./flags";
import { constraintsFor } from "./lessons";
import { violations, requiresReview, type ConstraintHit, type ConstraintSubject } from "./constraints";
import { fnSpec, getAutonomyLimits, tierFor } from "./autonomy";

const P = () => schema.aiProposals;

export type ProposeInput = {
  agentKey: string;
  agentVersion?: number;
  /** ads.pause, content.slot, post.publish, lead.next_action… (см. `FN_SPECS`). */
  fn: string;
  business: Business | null;
  subject?: { type: string; id: string } | null;
  source?: AiProposalSource;
  /** Снимок фактов: числа и id, без текста клиентов. */
  facts?: Record<string, unknown>;
  payload: Record<string, unknown>;
  why?: string;
  rulesApplied?: string[];
  skillVersions?: Record<string, string>;
  expected?: ProposalExpected | null;
  confidence?: number | null;
  risk?: "low" | "medium" | "high";
  amountCents?: number | null;
  reversible?: boolean;
  effect?: AiProposalEffect;
  aiRunId?: string | null;
  /** fn + subject + окно. Повтор с тем же ключом возвращает существующее предложение. */
  dedupeKey: string;
  /** Что проверить жёсткими правилами Глеба, кроме subject: объекты, бюджет, тексты, время. */
  check?: Omit<ConstraintSubject, "fn" | "subjectId">;
  /** Уже показано в другом месте (карточка правила на экране «Реклама»): не тень, а «ждёт решения» при любом уровне ≥ 1. */
  visible?: boolean;
  /** Карточка «Да/Нет», если предложение надо показать (уровень 2–3). Создаётся в той же транзакции. */
  approval?: Omit<RequestApprovalInput, "dedupeKey" | "aiRunId" | "business">;
  now?: Date;
};

export type ProposeResult = {
  /** null — контур выключен флагом `ai.loop`: ничего не записано, вызывающий работает как раньше. */
  proposal: AiProposal | null;
  status: AiProposalStatus | "off";
  tier: number;
  /** Новая запись (false — вернули существующую по dedupe_key). */
  created: boolean;
  /** Нарушены жёсткие правила: предложение не показано. */
  blocked: ConstraintHit[] | null;
  /** Почему уровень ниже настроенного или почему не показано (слова для журнала). */
  reason: string | null;
  approvalId: string | null;
  /** Уровень 4: вызывающий выполняет сам, отмена до `undoUntil` (`cancelProposal`). */
  autoExecute: boolean;
  undoUntil: Date | null;
};

const off: ProposeResult = { proposal: null, status: "off", tier: 0, created: false, blocked: null, reason: "ИИ-контур выключен", approvalId: null, autoExecute: false, undoUntil: null };

export async function proposeAction(input: ProposeInput): Promise<ProposeResult> {
  if (!(await aiLoopOn())) return off;
  const now = input.now ?? new Date();
  const [existing] = await db().select().from(P()).where(eq(P().dedupeKey, input.dedupeKey));
  if (existing) return resultOf(existing, false, null, null);

  const spec = fnSpec(input.fn);
  const effect = input.effect ?? spec.effect;
  const cons = await constraintsFor(input.business, input.fn, now);
  const hits = violations(cons, { fn: input.fn, subjectId: input.subject?.id ?? null, ...(input.check ?? {}) });
  const review = requiresReview(cons, input.fn);
  const t = await tierFor(input.fn, input.business, { effect, requireReview: !!review, now });
  const limits = await getAutonomyLimits();

  let status: AiProposalStatus;
  let blockedReason: string | null = null;
  if (hits.length) { status = "cancelled"; blockedReason = hits.map((h) => h.text).join("; ").slice(0, 500); }
  else if (t.tier === 0) { status = "cancelled"; blockedReason = "Функция выключена"; }
  else if (t.tier === 1) status = input.visible ? "pending" : "shadow";
  else if (t.tier === 4) status = "executing";
  else status = "pending";
  const undoUntil = status === "executing" ? new Date(now.getTime() + limits.messages.undoMinutes * 60_000) : null;

  const values = {
    business: input.business, agentKey: input.agentKey, agentVersion: input.agentVersion ?? 1, skillVersions: input.skillVersions ?? {},
    fn: input.fn, subjectType: input.subject?.type ?? null, subjectId: input.subject?.id ?? null, source: input.source ?? "ai",
    facts: input.facts ?? {}, payload: input.payload, why: (input.why ?? "").slice(0, 4000), rulesApplied: input.rulesApplied ?? [],
    expected: input.expected ?? null, confidence: input.confidence ?? null, risk: input.risk ?? "medium", amountCents: input.amountCents ?? null,
    reversible: input.reversible ?? effect !== "external_irreversible", effect, tier: t.tier, status, aiRunId: input.aiRunId ?? null,
    undoUntil, blockedReason: blockedReason ?? (t.reason && status !== "executing" ? t.reason : null), dedupeKey: input.dedupeKey, createdAt: now, updatedAt: now,
  };

  const { withTx } = await import("../../mutate");
  const out = await withTx(async (tx) => {
    const [row] = await tx.insert(P()).values(values).onConflictDoNothing({ target: P().dedupeKey }).returning();
    if (!row) {
      const [ex] = await tx.select().from(P()).where(eq(P().dedupeKey, input.dedupeKey));
      return { row: ex, created: false, notificationIds: [] as string[] };
    }
    let notificationIds: string[] = [];
    if (status === "pending" && input.approval) {
      const { requestApproval } = await import("../../approvals/service");
      const ap = await requestApproval(tx, { ...input.approval, business: input.business, aiRunId: input.aiRunId ?? null, dedupeKey: `ai:${input.dedupeKey}`, now });
      notificationIds = ap.notificationIds;
      const [linked] = await tx.update(P()).set({ approvalId: ap.id, updatedAt: now }).where(eq(P().id, row.id)).returning();
      return { row: linked, created: true, notificationIds };
    }
    return { row, created: true, notificationIds };
  });
  if (out.notificationIds.length) {
    const { deliverMany } = await import("../../notify");
    await deliverMany(out.notificationIds).catch(() => undefined);
  }
  return resultOf(out.row, out.created, hits.length ? hits : null, out.created ? (blockedReason ?? t.reason) : null);
}

function resultOf(p: AiProposal, created: boolean, blocked: ConstraintHit[] | null, reason: string | null): ProposeResult {
  return {
    proposal: p, status: p.status, tier: p.tier, created, blocked, reason: reason ?? p.blockedReason ?? null, approvalId: p.approvalId,
    autoExecute: p.status === "executing", undoUntil: p.undoUntil,
  };
}

/** Привязать карточку, созданную вызывающим отдельно. */
export async function linkApproval(proposalId: string, approvalId: string): Promise<void> {
  await db().update(P()).set({ approvalId, status: "pending", updatedAt: new Date() }).where(and(eq(P().id, proposalId), inArray(P().status, ["pending", "shadow"])));
}

// ------------------------------------------------------------------ решение Глеба

export type ApprovalDecision = {
  decision: "approve" | "reject";
  actorId: string | null;
  via?: string | null;
  comment?: string | null;
  /** Нормализованная причина «Нет» (`REASON_CODES`); прочее → `other`. */
  reasonCode?: string | null;
  /** Правка Глеба (ключи payload). */
  edit?: Record<string, unknown> | null;
  now?: Date;
};

const reasonOf = (v: string | null | undefined): ReasonCode | null => (!v ? null : (REASON_CODES as readonly string[]).includes(v) ? (v as ReasonCode) : "other");

/** Что за функция у карточки, у которой нет предложения (старые виды): `ads.pause`, `post.publish`… */
const fnOfKind = (kind: string) => kind;

/**
 * Хук решения (03-spec §7.1): вызывается из `decideApproval` в той же транзакции, ПОСЛЕ записи решения.
 * Пишет решение, комментарий, причину и правку в `ai_proposals` (если предложения у карточки нет — создаёт запись
 * «по карточке», чтобы комментарий не терялся). Разбор комментария (`feedback_to_rule`) идёт позже, в воркере.
 * Никогда не роняет решение: ошибка пишется в лог, транзакция решения продолжается (точка сохранения).
 */
export async function onApprovalDecided(tx: Tx, approval: Approval, d: ApprovalDecision): Promise<void> {
  try {
    await tx.transaction(async (sp) => {
      const now = d.now ?? new Date();
      const comment = d.comment?.trim() || null;
      const status: AiProposalStatus = d.decision === "reject" ? "rejected" : d.edit && Object.keys(d.edit).length ? "edited" : "approved";
      const set = {
        status, decidedBy: d.actorId, decidedVia: d.via ?? "web", decidedAt: now, decisionComment: comment,
        decisionEdit: d.edit && Object.keys(d.edit).length ? d.edit : null, reasonCode: d.decision === "reject" ? reasonOf(d.reasonCode) ?? (comment ? "other" : null) : reasonOf(d.reasonCode),
        feedbackState: comment ? ("pending" as const) : null, updatedAt: now,
      };
      const updated = await sp.update(P()).set(set).where(and(eq(P().approvalId, approval.id), inArray(P().status, ["pending", "shadow"]))).returning({ id: P().id });
      if (updated.length) return;
      const [run] = approval.aiRunId ? await sp.select({ agentKey: schema.aiRuns.agentKey, v: schema.aiRuns.agentVersion }).from(schema.aiRuns).where(eq(schema.aiRuns.id, approval.aiRunId)) : [];
      const spec = fnSpec(fnOfKind(approval.kind));
      await sp.insert(P()).values({
        business: approval.business, agentKey: run?.agentKey ?? `approval:${approval.kind}`, agentVersion: run?.v ?? 1, fn: fnOfKind(approval.kind),
        subjectType: approval.entityType, subjectId: approval.entityId, source: approval.aiRunId ? "ai" : "rule",
        // по карточке: только числа, без текста payload (там может быть текст клиенту)
        facts: { amountCents: approval.amountCents ?? null, risk: approval.risk }, payload: { approvalKind: approval.kind },
        why: "", risk: approval.risk, amountCents: approval.amountCents, reversible: approval.reversible === "yes", effect: spec.effect,
        tier: 3, approvalId: approval.id, aiRunId: approval.aiRunId, dedupeKey: `approval:${approval.id}`, createdAt: approval.createdAt, ...set,
      }).onConflictDoUpdate({ target: P().dedupeKey, set });
    });
  } catch (e) {
    console.error("[ai-loop] onApprovalDecided", (e as Error).message);
  }
}

/**
 * Комментарий к УЖЕ принятому решению (ответ на «Одобрено» в боте, позже в панели): дописывается к `decision_comment`,
 * разбор `feedback_to_rule` подхватит его в воркере. Только для решённых предложений: у ожидающего решения комментарий идёт
 * вместе с «Нет» (`onApprovalDecided`). Возвращает `false`, если решённого предложения нет (комментарий опоздал или карточка без предложения).
 * Ссылка — `{ proposalId }` или `{ approvalId }` карточки; запись в журнале аудита ведёт эта же функция.
 */
export async function addDecisionComment(
  ref: { proposalId: string } | { approvalId: string }, comment: string, opts: { actorId?: string | null; via?: string | null; now?: Date } = {},
): Promise<boolean> {
  const text = comment.trim().slice(0, 2000);
  if (!text) return false;
  const where = "proposalId" in ref ? eq(P().id, ref.proposalId) : eq(P().approvalId, ref.approvalId);
  const r = await db().update(P()).set({
    decisionComment: sql`case when ${P().decisionComment} is null or ${P().decisionComment} = '' then ${text} else ${P().decisionComment} || E'\n' || ${text} end`,
    feedbackState: "pending", updatedAt: opts.now ?? new Date(),
  }).where(and(where, sql`${P().status} not in ('shadow', 'pending')`)).returning({ id: P().id, approvalId: P().approvalId });
  const row = r[0];
  if (!row) return false;
  if (row.approvalId) {
    const { mutate, userActor, withTx } = await import("../../mutate");
    await withTx((tx) => mutate(tx, { entityType: "approval", entityId: row.approvalId!, actor: userActor(opts.actorId), changes: { comment: [null, text] } }));
  }
  return true;
}

// ------------------------------------------------------------------ выполнение и итог

/** Исполнитель сделал действие: `done`, ссылка на результат, срок проверки результата. */
export async function markExecuted(proposalId: string, ref: { type: string; id: string } | null, now = new Date()): Promise<void> {
  const [p] = await db().select().from(P()).where(eq(P().id, proposalId));
  if (!p) return;
  const days = p.expected?.horizonDays ?? DEFAULT_HORIZON[p.fn.split(".")[0]] ?? 7;
  await db().update(P()).set({ status: "done", executedAt: now, actionRef: ref ?? p.actionRef, outcomeDueAt: new Date(now.getTime() + days * 86_400_000), updatedAt: now })
    .where(and(eq(P().id, proposalId), inArray(P().status, ["approved", "edited", "executing"])));
}

export async function markFailed(proposalId: string, error: string, now = new Date()): Promise<void> {
  await db().update(P()).set({ status: "failed", blockedReason: error.slice(0, 500), updatedAt: now }).where(eq(P().id, proposalId));
}

/** Через сколько дней смотреть результат по умолчанию (по первой части fn). */
export const DEFAULT_HORIZON: Record<string, number> = { ads: 7, post: 7, video: 7, content: 7, reply: 1, lead: 3, quote: 7, lab: 14, brief: 1 };

/**
 * Окно отмены уровня 4: «Отменить» до `undo_until`. Возвращает false, если окно прошло или уже отменено.
 * Сам эффект (сообщение в очереди, публикация в слоте) отменяет вызывающий; здесь — статус и журнал.
 */
export async function cancelProposal(proposalId: string, by: string | null, now = new Date()): Promise<boolean> {
  const r = await db().update(P()).set({ status: "cancelled", blockedReason: "Отменено в окне отмены", decidedBy: by, decidedAt: now, decidedVia: "web", updatedAt: now })
    .where(and(eq(P().id, proposalId), eq(P().status, "executing"), sql`${P().undoUntil} > ${now.toISOString()}::timestamptz`)).returning({ id: P().id });
  return r.length > 0;
}

/**
 * Состояние карточек → предложения (каждые несколько минут): истекло / отозвано / выполнено / не удалось.
 * Так П3 не нужно звать нас на каждое изменение карточки: только решение (`onApprovalDecided`).
 */
export async function syncProposals(now = new Date()): Promise<{ expired: number; done: number; failed: number }> {
  const A = schema.approvals;
  const rows = await db().select({ p: P(), a: { status: A.status, executedAt: A.executedAt, execError: A.execError, closedReason: A.closedReason } })
    .from(P()).innerJoin(A, eq(A.id, P().approvalId))
    .where(inArray(P().status, ["pending", "approved", "edited"]));
  let expired = 0, done = 0, failed = 0;
  for (const { p, a } of rows) {
    if (p.status === "pending" && (a.status === "expired" || a.status === "cancelled" || a.status === "superseded")) {
      await db().update(P()).set({ status: a.status === "superseded" ? "superseded" : a.status === "cancelled" ? "cancelled" : "expired", blockedReason: a.closedReason, updatedAt: now }).where(eq(P().id, p.id));
      expired++;
    } else if ((p.status === "approved" || p.status === "edited") && a.executedAt) {
      await markExecuted(p.id, p.actionRef ?? (p.subjectType && p.subjectId ? { type: p.subjectType, id: p.subjectId } : null), a.executedAt);
      done++;
    } else if ((p.status === "approved" || p.status === "edited") && a.execError) {
      await markFailed(p.id, a.execError, now);
      failed++;
    }
  }
  // уровень 4: окно отмены прошло — действие считается выполненным
  const due = await db().update(P()).set({ status: "done", executedAt: sql`coalesce(${P().executedAt}, ${P().undoUntil})`, updatedAt: now })
    .where(and(eq(P().status, "executing"), lte(P().undoUntil, now), isNull(P().approvalId))).returning({ id: P().id, fn: P().fn, at: P().undoUntil });
  for (const d of due) {
    const days = DEFAULT_HORIZON[d.fn.split(".")[0]] ?? 7;
    await db().update(P()).set({ outcomeDueAt: new Date((d.at ?? now).getTime() + days * 86_400_000) }).where(and(eq(P().id, d.id), isNull(P().outcomeDueAt)));
  }
  return { expired, done: done + due.length, failed };
}

/** Строка «Запомнить как правило: „…“? Да/Нет» для карточки (П3): кандидат из комментария к этой карточке. */
export async function pendingRuleFor(approvalId: string): Promise<{ lessonId: string; text: string } | null> {
  const [p] = await db().select({ lessonIds: P().lessonIds }).from(P()).where(eq(P().approvalId, approvalId));
  if (!p?.lessonIds.length) return null;
  const [l] = await db().select({ id: schema.designLessons.id, rule: schema.designLessons.rule }).from(schema.designLessons)
    .where(and(inArray(schema.designLessons.id, p.lessonIds), eq(schema.designLessons.status, "candidate")));
  return l ? { lessonId: l.id, text: l.rule } : null;
}
