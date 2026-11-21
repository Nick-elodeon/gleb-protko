/**
 * «Версия 2» карточки (03-spec §4.3, §7.2): комментарий к карточке → ИИ переделывает текст → та же карточка с «Было / Стало».
 *
 *   reviseApproval(session, approvalId, comment) → { ok, newId, version } | { ok: false, code, message }
 *
 * Что переделывается: подпись поста (`post.publish`) и текст ответа клиенту HomeStory (`message.send`). Остальные виды ИИ не
 * переписывает: вызывающий (кнопка «Комментарий») тогда сохраняет комментарий как «Нет · нужна правка», правило из него
 * всё равно выводится (`onApprovalDecided`). Текст клиентов Polar в ИИ не уходит: для Polar ответы не переделываются.
 *
 * Как устроено: старая карточка закрывается как `superseded` («есть версия 2»), новая запрашивается с тем же сроком,
 * предыдущим текстом в `preview.revision` и ссылкой на ИИ-запуск (источник «ИИ»). Предложение `ai_proposals` переезжает на новую
 * карточку, комментарий уходит в разбор `feedback_to_rule`: если он вывел правило о деньгах, клиентах или рекламе,
 * в новой карточке появляется строка «Запомнить как правило: „…“? Да/Нет» (`pendingRuleFor`).
 * Числа и ссылки ИИ не выдумывает: любое число и любая ссылка в новом тексте должны быть в прежнем тексте или в комментарии.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Approval } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { SYSTEM, userActor, withTx } from "@/lib/mutate";
import { defineAgent } from "@/lib/ai/define-agent";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { assertMayHandle, requestApproval, supersedeForRevision } from "./service";
import { postName } from "./describe";
import { postFingerprint } from "./registry";
import { CARD_MAX_VERSION } from "@/lib/contracts";
import { t as tl } from "@/i18n";

export const MAX_VERSION = CARD_MAX_VERSION;
const MAX_TEXT = 2200;

export const ReviseInput = z.object({ approvalId: z.string().uuid(), comment: z.string().max(2000) });
export type ReviseInput = z.infer<typeof ReviseInput>;
export const ReviseOutput = z.object({
  text: z.string().min(1).max(MAX_TEXT).meta({ title: "Новый текст", description: "Полный текст целиком, на том же языке" }),
  changes: z.string().max(160).meta({ title: "Что изменено", description: "Одна фраза по-русски: что поменяли по комментарию" }),
});
export type ReviseOutput = z.infer<typeof ReviseOutput>;

export const REVISE_RULES = [
  "Ты переделываешь текст (подпись поста или ответ клиенту) по комментарию владельца. Пишешь на языке исходного текста.",
  "Сделай ровно то, о чём просит комментарий, остальное оставь как было: смысл, тон, структуру, эмодзи и абзацы.",
  "Не добавляй чисел, цен, дат, телефонов и ссылок, которых нет в исходном тексте или комментарии. Не обещай ничего нового.",
  "Правила владельца (facts.owner_rules), если есть, обязательны. Пиши текст целиком, не только изменённое место.",
].join("\n");

const NUMBERS = /\d[\d\s.,]*\d|\d/g;
const LINKS = /https?:\/\/\S+|www\.\S+/gi;
const digits = (s: string) => new Set((s.match(NUMBERS) ?? []).map((x) => x.replace(/\D/g, "")).filter(Boolean));

/** Чистая проверка ответа модели: ничего нового в числах и ссылках, текст действительно другой. */
export function validateRevision(out: ReviseOutput, current: string, comment: string): string[] {
  const issues: string[] = [];
  const allowed = new Set([...digits(current), ...digits(comment)]);
  const fresh = [...digits(out.text)].filter((d) => !allowed.has(d));
  if (fresh.length) issues.push(`В тексте появились числа, которых не было: ${fresh.slice(0, 3).join(", ")}`);
  const links = new Set([...(current + " " + comment).matchAll(LINKS)].map((m) => m[0]));
  const newLinks = [...out.text.matchAll(LINKS)].map((m) => m[0]).filter((l) => !links.has(l));
  if (newLinks.length) issues.push("В тексте появилась ссылка, которой не было");
  if (out.text.trim() === current.trim()) issues.push("Текст не изменился");
  return issues;
}

type Target = { text: string; language: string | null; contactIds?: string[]; rules: string[] };

/** Текст карточки, который можно переделать, и что можно передавать модели. */
async function loadTarget(a: Approval): Promise<Target | null> {
  if (a.kind === "post.publish" && a.entityType === "post" && a.entityId) {
    const [p] = await db().select({ caption: schema.posts.caption, language: schema.posts.language }).from(schema.posts).where(eq(schema.posts.id, a.entityId));
    if (!p) return null;
    const { lessonsFor } = await import("@/lib/ai/loop");
    const rules = (await lessonsFor("carousel_composer", a.business, "post.caption").catch(() => [])).map((r) => r.rule);
    return { text: p.caption, language: p.language, rules };
  }
  if (a.kind === "message.send" && a.business === "homestory" && a.entityType === "conversation" && a.entityId) {
    const text = String(((a.editedPayload ?? a.payload) as { text?: unknown }).text ?? "");
    const [conv] = await db().select({ contactId: schema.conversations.contactId }).from(schema.conversations).where(eq(schema.conversations.id, a.entityId));
    return { text, language: null, contactIds: conv ? [conv.contactId] : undefined, rules: [] };
  }
  return null;
}

/** Видов, которые ИИ переделывает по комментарию. Остальные: комментарий = «Нет · нужна правка». */
export function canRevise(a: Pick<Approval, "kind" | "business">): boolean {
  return a.kind === "post.publish" || (a.kind === "message.send" && a.business === "homestory");
}

export const reviseAgent = defineAgent<ReviseInput, ReviseOutput>({
  key: "card_reviser", version: 1, title: "Версия 2 карточки по комментарию",
  purpose: "Переделать подпись поста или ответ клиенту так, как просит владелец в комментарии.",
  input: ReviseInput, output: ReviseOutput, model: "fast", feature: "revision", manualStep: false, approval: null,
  instructions: REVISE_RULES,
  budgetHint: { maxOutputTokens: 900, timeoutMs: 40_000 },
  async context(_e, input) {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, input.approvalId));
    const t = a ? await loadTarget(a) : null;
    if (!a || !t) throw new Error(tl("decisions.revise.kartochkuNelzyaPeredelat"));
    return {
      business: a.business, classes: a.kind === "message.send" ? ["C1", "C2"] : ["C0", "C1"], contactIds: t.contactIds,
      specialCategory: textHasSpecialCategory(input.comment) || textHasSpecialCategory(t.text),
      facts: { kind: a.kind, language: t.language, current_text: t.text, owner_comment: input.comment.slice(0, 600), ...(t.rules.length ? { owner_rules: t.rules } : {}) },
    };
  },
  validate(out, ctx) {
    return validateRevision(out, String(ctx.facts.current_text ?? ""), String(ctx.facts.owner_comment ?? ""));
  },
});

export type ReviseResult =
  | { ok: true; newId: string; version: number; message: string }
  | { ok: false; code: "not_supported" | "ai_unavailable" | "bad_answer" | "too_many" | "busy"; message: string };

const sha = (v: string) => createHash("sha1").update(v).digest("hex").slice(0, 12);
const shortTitle = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);

/**
 * Переделать карточку по комментарию. Ничего не меняется, пока ИИ не дал годный текст: при сбое карточка остаётся как была.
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
  if (!canRevise(a)) return { ok: false, code: "not_supported", message: "Эту карточку ИИ не переделывает." };
  const prev = (a.preview as { revision?: { n?: number } }).revision;
  const version = (prev?.n ?? 1) + 1;
  if (version > MAX_VERSION) return { ok: false, code: "too_many", message: `Уже ${MAX_VERSION} версий. Откройте раздел и поправьте текст сами.` };
  const target = await loadTarget(a);
  if (!target) return { ok: false, code: "not_supported", message: "Текста для правки нет." };
  if (textHasSpecialCategory(comment) || textHasSpecialCategory(target.text)) return { ok: false, code: "not_supported", message: "В тексте есть данные о здоровье: ИИ их не читает. Поправьте текст сами." };
  // S9: ответ человеку, который ещё и клиент Polar, ИИ не переделывает (переписка Polar не уходит в ИИ).
  const { polarTextBlocked } = await import("@/lib/ai/polar-text");
  if (await polarTextBlocked({ contactIds: target.contactIds })) return { ok: false, code: "not_supported", message: "Это клиент Polar: его переписка не уходит в ИИ. Поправьте текст сами." };

  const { runAgent } = await import("@/lib/ai/run-agent");
  const r = await runAgent<ReviseInput, ReviseOutput>("card_reviser", { type: "approval", id: a.id }, { approvalId: a.id, comment }, SYSTEM, {
    idempotencyKey: `revise:${a.id}:${sha(comment)}`, business: a.business, noManualStep: true,
  });
  if (r.mode !== "ai" && (r.reason === "ai_failed" || r.issues?.length)) return { ok: false, code: "bad_answer", message: "ИИ не справился с правкой. Карточка осталась как была: напишите точнее или поправьте сами." };
  if (r.mode !== "ai" || !r.output) return { ok: false, code: "ai_unavailable", message: `ИИ сейчас не переделывает: ${r.reasonText ?? "нет ответа"}. Карточка осталась как была.` };
  const text = r.output.text.trim();
  if (validateRevision({ ...r.output, text }, target.text, comment).length) return { ok: false, code: "bad_answer", message: "ИИ не справился с правкой. Карточка осталась как была: напишите точнее или поправьте сами." };

  const wasTitle = a.title;
  const out = await withTx(async (tx) => {
    const old = await supersedeForRevision(tx, a.id, userActor(session.userId), now);
    let title = a.title, summary = a.summary, preview: Record<string, unknown> = { ...a.preview }, checks = a.checks, payload = a.payload, risk = a.risk;
    let entityVersion: string | null | undefined;
    if (a.kind === "post.publish" && a.entityId) {
      const [p] = await tx.update(schema.posts).set({ caption: text, updatedAt: now }).where(eq(schema.posts.id, a.entityId)).returning();
      if (p) {
        const name = postName(p);
        title = a.preview.manual === true ? `Опубликуйте сами: «${name}» (пакет готов)` : `Опубликовать «${name}» в Instagram`;
        preview = { ...preview, text, name };
        entityVersion = postFingerprint(p);
      }
    } else {
      payload = { ...a.payload, text };
      preview = { ...preview, text };
    }
    preview.revision = { n: version, was: { title: wasTitle, text: target.text }, now: { title, text }, comment: comment.slice(0, 500), changes: r.output!.changes, from: old.id };
    const created = await requestApproval(tx, {
      kind: a.kind as never, entity: a.entityType && a.entityId ? { type: a.entityType, id: a.entityId } : null, title: shortTitle(title), summary, payload, preview, checks, risk,
      amountCents: a.amountCents, requestedBy: a.requestedBy, business: a.business, why: a.why, reversible: a.reversible === "yes",
      expiresAt: a.expiresAt ?? undefined, assigneeUserId: a.assigneeUserId, assigneeRole: a.assigneeRole, aiRunId: r.runId, notify: false, now,
      ...(entityVersion !== undefined ? { entityVersion } : {}),
    });
    await relinkProposal(tx, old, created.id, comment, now, session.userId);
    return created.id;
  });
  // правило из комментария: сразу, чтобы строка «Запомнить как правило?» была в новой карточке (при сбое разберёт воркер)
  try {
    const [p] = await db().select({ id: schema.aiProposals.id }).from(schema.aiProposals).where(eq(schema.aiProposals.approvalId, out));
    if (p) await (await import("@/lib/ai/loop/feedback")).processFeedback(p.id);
  } catch (e) { console.error("[revise] feedback", (e as Error).message); }
  return { ok: true, newId: out, version, message: `Версия ${version} готова: ${r.output.changes || "текст переделан"}` };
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
