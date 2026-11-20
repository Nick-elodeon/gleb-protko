/**
 * Комментарий → правило (03-spec §7.2). Воркер (`ai-loop`, задача `feedback`, каждые 2 минуты) берёт предложения с
 * `feedback_state = 'pending'` и прогоняет комментарий через `feedback_to_rule`:
 *   one_off            → ничего не запоминаем;
 *   preference / fact  → правило включено сразу (`owner_direct`), видно в «Чему научился ИИ» с ✕;
 *   rule               → о деньгах, клиентах или рекламе: кандидат, в карточке строка «Запомнить как правило: „…“? Да/Нет»;
 *                        об остальном (контент, время публикаций): включено сразу, с ✕.
 * Без ИИ (нет ключа, лимит, пауза): комментарий становится кандидатом дословно — включает Глеб одним нажатием.
 * Комментарий с особыми словами (здоровье) модели не отправляется и правилом не становится.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { AiProposal, Business, LessonArea } from "../../db/schema";
import type { ContextPack } from "../define-agent";
import { textHasSpecialCategory } from "../classes";
import { SYSTEM } from "../../mutate";
import { createLesson } from "./lessons";
import { parseConstraint } from "./constraints";
import type { FeedbackOutput } from "../agents/feedback-to-rule";

const P = () => schema.aiProposals;

/** Виды карточек, у которых заголовок и данные могут касаться клиента: их модель не видит. */
const CLIENT_FN = /^(message|reply|quote|crm|deal|order|lead|booking|client|data|refund|discount|invoice)\b/;

export function areaOfFn(fn: string): LessonArea {
  const head = fn.split(".")[0];
  if (head === "ads" || head === "marketing" || head === "lab" || head === "mkt") return "ads";
  if (head === "post" || head === "caption") return "caption";
  if (head === "content") return "plan";
  if (head === "message" || head === "reply") return "reply";
  if (head === "lead" || head === "quote" || head === "deal" || head === "order") return "leads";
  if (head === "brief" || head === "digest") return "brief";
  if (head === "month" || head === "finance" || head === "expense" || head === "invoice") return "finance";
  if (head === "video") return "video";
  return "plan";
}

/** Контекст модели: функция, решение, комментарий; без payload (там бывает текст клиенту) и без имён. */
export async function feedbackContext(proposalId: string): Promise<ContextPack> {
  const [p] = await db().select().from(P()).where(eq(P().id, proposalId));
  if (!p) throw new Error("Предложение не найдено");
  let title: string | null = null;
  if (p.approvalId && !CLIENT_FN.test(p.fn)) {
    const [a] = await db().select({ title: schema.approvals.title }).from(schema.approvals).where(eq(schema.approvals.id, p.approvalId));
    title = a?.title ?? null;
  }
  const comment = p.decisionComment ?? "";
  return {
    business: p.business, classes: ["C1"],
    specialCategory: textHasSpecialCategory(comment) || (title ? textHasSpecialCategory(title) : false),
    facts: {
      agent_key: p.agentKey, fn: p.fn, business: p.business, decision: p.status, reason_code: p.reasonCode,
      subject_type: p.subjectType, subject_id: p.subjectId, card_title: title, amount_cents: p.amountCents,
      owner_comment: comment.slice(0, 600),
    },
  };
}

const DIRECT_TOPICS = new Set(["content", "other"]);

/** Записать правило по ответу модели. Возвращает id урока или null (one_off). */
export async function applyFeedback(p: AiProposal, out: FeedbackOutput): Promise<string | null> {
  if (out.kind === "one_off" || !out.rule_text.trim()) return null;
  const constraint = out.constraint ? parseConstraint(out.constraint) : null;
  // never_touch только на объект этого предложения: модель не может назначить чужой id
  const safeConstraint = constraint?.type === "never_touch" && constraint.objectId !== p.subjectId ? null : constraint;
  const moneyish = !DIRECT_TOPICS.has(out.topic) || safeConstraint?.type === "never_touch" || safeConstraint?.type === "budget_cap";
  // Сразу действует только слово владельца. Комментарий менеджера — кандидат: владелец принимает его в «Чему научился ИИ».
  const byOwner = await decidedByOwner(p.decidedBy);
  const direct = byOwner && (out.kind === "preference" || out.kind === "fact" || !moneyish);
  const lesson = await createLesson({
    business: (p.business as Business | null) ?? null, area: out.area, rule: out.rule_text, kind: out.kind,
    agentKeys: out.agent_keys.length ? out.agent_keys : [], fns: out.fns, polarity: out.polarity, constraint: safeConstraint,
    skillKey: null, sourceProposalId: p.id, ownerDirect: direct, createdBy: p.decidedBy,
  });
  return lesson.id;
}

/** Решал владелец (роль `owner`)? Нет пользователя или другая роль — нет. */
export async function decidedByOwner(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const [u] = await db().select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, userId));
  return u?.role === "owner";
}

/** Разобрать один комментарий. */
export async function processFeedback(proposalId: string): Promise<"done" | "skipped" | "failed" | "noop"> {
  const [p] = await db().select().from(P()).where(eq(P().id, proposalId));
  if (!p || p.feedbackState !== "pending") return "noop";
  const comment = (p.decisionComment ?? "").trim();
  const finish = async (state: "done" | "skipped" | "failed", lessonId: string | null) => {
    await db().update(P()).set({
      feedbackState: state, updatedAt: new Date(),
      ...(lessonId ? { lessonIds: sql`array_append(${P().lessonIds}, ${lessonId}::uuid)` } : {}),
    }).where(and(eq(P().id, p.id), eq(P().feedbackState, "pending")));
    return state;
  };
  if (!comment || textHasSpecialCategory(comment)) return finish("skipped", null);
  try {
    const { runAgent } = await import("../run-agent");
    await import("../agents/feedback-to-rule");
    const r = await runAgent<{ proposalId: string }, FeedbackOutput>("feedback_to_rule", { type: "ai_proposal", id: p.id }, { proposalId: p.id }, SYSTEM, {
      idempotencyKey: `feedback_to_rule:${p.id}`, business: p.business,
    });
    if (r.mode === "ai" && r.output) return finish("done", await applyFeedback(p, r.output));
    if (r.reason === "special_category") return finish("skipped", null);
    // без ИИ: дословно, кандидатом (включит Глеб)
    const l = await createLesson({
      business: p.business, area: areaOfFn(p.fn), rule: comment.slice(0, 200), kind: "rule", agentKeys: [], fns: [p.fn], sourceProposalId: p.id,
      ownerDirect: false, createdBy: p.decidedBy,
    });
    return finish("done", l.id);
  } catch (e) {
    console.error("[ai-loop] feedback", (e as Error).message);
    return finish("failed", null);
  }
}

export async function processPendingFeedback(limit = 20): Promise<{ done: number; skipped: number; failed: number }> {
  const rows = await db().select({ id: P().id }).from(P()).where(eq(P().feedbackState, "pending")).orderBy(P().decidedAt).limit(limit);
  const out = { done: 0, skipped: 0, failed: 0 };
  for (const r of rows) {
    const s = await processFeedback(r.id);
    if (s === "done") out.done++; else if (s === "skipped") out.skipped++; else if (s === "failed") out.failed++;
  }
  return out;
}
