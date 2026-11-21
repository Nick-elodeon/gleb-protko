/**
 * «Версия 2» карточки (03-spec §4.3, §7.2): комментарий к карточке → ИИ переделывает её → та же карточка с «Было / Стало».
 *
 *   reviseApproval(session, approvalId, comment) → { ok, newId, version } | { ok: false, code, message }
 *
 * Что переделывается (обработчики в `revisions/`): подпись поста, ответ или напоминание клиенту, текст рассылки, инструкция
 * «Сделайте сами» в рекламе (`text.ts`); КП — состав, количество, скидка, сумма с пересчётом кодом и проверкой лимитов (`quote.ts`);
 * контент-план недели (`plan.ts`); задача команде (`task.ts`). Счёт, расход, закрытие месяца, права и данные ИИ не переписывает: он честно
 * говорит почему (`noReviseReason`), а комментарий всё равно записывается как «Нет · нужна правка», и правило из него выводится
 * (`onApprovalDecided`). Текст клиентов Polar в ИИ не уходит: для Polar можно переделать только шаблон (S9, `@/lib/ai/polar-text`).
 *
 * Как устроено: сначала обработчик готовит версию 2 (вызов модели, пересчёт чисел кодом, проверки лимитов); пока он не вернул годный
 * результат, карточка остаётся как была. Потом одной транзакцией: старая карточка закрывается как `superseded` («есть версия 2»),
 * объект (пост, КП, рассылка, идеи плана) обновляется, новая карточка запрашивается с тем же сроком, предыдущим видом в
 * `preview.revision` и ссылкой на ИИ-запуск (источник «ИИ»). Предложение `ai_proposals` переезжает на новую карточку, комментарий
 * уходит в разбор `feedback_to_rule`: если он вывел правило о деньгах, клиентах или рекламе, в новой карточке появляется строка
 * «Запомнить как правило: „…“? Да/Нет» (`pendingRuleFor`). Версий не больше 5 (`CARD_MAX_VERSION`); деньги и лимиты считаются заново для каждой.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Approval } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { userActor, withTx } from "@/lib/mutate";
import { assertMayHandle, requestApproval, supersedeForRevision } from "./service";
import { CARD_MAX_VERSION } from "@/lib/contracts";
import { t as tl } from "@/i18n";
import { canRevise, handlerFor, noReviseReason } from "./revisions";
import type { ReviseCode } from "./revisions/types";

export { canRevise, noReviseReason };
export { validateRevision, reviseAgent, ReviseInput, ReviseOutput, REVISE_RULES } from "./revisions/text";
export const MAX_VERSION = CARD_MAX_VERSION;

export type ReviseResult =
  | { ok: true; newId: string; version: number; message: string }
  | { ok: false; code: ReviseCode; message: string };

const shortTitle = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);

/**
 * Переделать карточку по комментарию. Ничего не меняется, пока ИИ не дал годный результат: при сбое карточка остаётся как была.
 * @throws UserError — нет прав, карточка уже решена, пустой комментарий.
 */
export async function reviseApproval(session: Pick<Session, "userId">, approvalId: string, rawComment: string, now = new Date()): Promise<ReviseResult> {
  const comment = rawComment.trim();
  if (comment.length < 2) throw new UserError(tl("decisions.revise.napishiteChtoPomenyat"));
  const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, approvalId));
  if (!a) throw new NotFound(tl("decisions.revise.kartochkaNeNaydena"));
  if (a.status !== "pending") throw new UserError(tl("decisions.revise.kartochkaUzheNeZhdet"), 409);
  await assertMayHandle(a, session.userId, { now });
  // Ролик из видео в боте: комментарий переделывает монтаж (версия 2), а не подпись (`video-editor/auto.ts`)
  if (a.kind === "post.publish" && (a.preview as { origin?: unknown } | null)?.origin === "video") {
    const { reviseMontage } = await import("@/lib/video-editor/auto");
    return reviseMontage(session, a, comment, now);
  }
  const handler = handlerFor(a);
  if (!handler) return { ok: false, code: "not_supported", message: noReviseReason(a) };
  const prev = (a.preview as { revision?: { n?: number } }).revision;
  const version = (prev?.n ?? 1) + 1;
  if (version > MAX_VERSION) return { ok: false, code: "too_many", message: tl("decisions.revise.tooMany", { max: MAX_VERSION }) };
  const why = await handler.refusal(a);
  if (why) return { ok: false, code: "not_supported", message: why };

  const prepared = await handler.prepare(a, comment);
  if (!prepared.ok) return prepared;
  const plan = prepared.plan;

  const out = await withTx(async (tx) => {
    const old = await supersedeForRevision(tx, a.id, userActor(session.userId), now);
    const entityVersion = plan.apply ? await plan.apply(tx) : undefined;
    const preview: Record<string, unknown> = { ...(plan.preview ?? a.preview) };
    preview.revision = { n: version, was: plan.was, now: plan.now, comment: comment.slice(0, 500), changes: plan.changes, from: old.id };
    const title = shortTitle(plan.title);
    const created = await requestApproval(tx, {
      kind: (plan.kind ?? a.kind) as never, entity: a.entityType && a.entityId ? { type: a.entityType, id: a.entityId } : null, title,
      summary: plan.summary ?? a.summary, payload: plan.payload ?? a.payload, preview, checks: plan.checks ?? a.checks, risk: plan.risk ?? a.risk,
      amountCents: plan.amountCents !== undefined ? plan.amountCents : a.amountCents, requestedBy: a.requestedBy, business: a.business, why: plan.why ?? a.why,
      reversible: a.reversible === "yes", expiresAt: a.expiresAt ?? undefined, assigneeUserId: a.assigneeUserId, assigneeRole: a.assigneeRole, aiRunId: plan.aiRunId,
      notify: false, now,
      ...(entityVersion !== undefined ? { entityVersion } : plan.entityVersion !== undefined ? { entityVersion: plan.entityVersion } : {}),
    });
    await relinkProposal(tx, old, created.id, comment, now, session.userId);
    return created.id;
  });
  // правило из комментария: сразу, чтобы строка «Запомнить как правило?» была в новой карточке (при сбое разберёт воркер)
  try {
    const [p] = await db().select({ id: schema.aiProposals.id }).from(schema.aiProposals).where(eq(schema.aiProposals.approvalId, out));
    if (p) await (await import("@/lib/ai/loop/feedback")).processFeedback(p.id);
  } catch (e) { console.error("[revise] feedback", (e as Error).message); }
  return { ok: true, newId: out, version, message: tl("decisions.revise.versionReady", { version, changes: plan.changes }) };
}

/** Предложение ИИ переезжает на новую карточку; комментарий ждёт разбора. Нет предложения у старого вида: создаём запись по карточке. */
async function relinkProposal(tx: Parameters<Parameters<typeof withTx>[0]>[0], old: Approval, newId: string, comment: string, now: Date, commentBy: string | null) {
  const P = schema.aiProposals;
  const set = { approvalId: newId, status: "pending" as const, decisionComment: comment, feedbackState: "pending" as const,
    // `decidedBy` до решения — автор комментария: `applyFeedback` включает правило сразу только для владельца (иначе кандидат)
    decidedBy: commentBy, decidedAt: null, updatedAt: now };
  const updated = await tx.update(P).set(set).where(and(eq(P.approvalId, old.id), inArray(P.status, ["pending", "shadow"]))).returning({ id: P.id });
  if (updated.length) return;
  const { fnSpec } = await import("@/lib/ai/loop/autonomy");
  const spec = fnSpec(old.kind);
  await tx.insert(P).values({
    business: old.business, agentKey: `approval:${old.kind}`, fn: old.kind, subjectType: old.entityType, subjectId: old.entityId, source: old.aiRunId ? "ai" : "rule",
    facts: { amountCents: old.amountCents ?? null, risk: old.risk }, payload: { approvalKind: old.kind }, why: "", risk: old.risk, amountCents: old.amountCents,
    reversible: old.reversible === "yes", effect: spec.effect, tier: 3, createdAt: old.createdAt, dedupeKey: `approval:${newId}`, ...set,
  }).onConflictDoUpdate({ target: P.dedupeKey, set });
}
