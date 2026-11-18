/**
 * The linter connected to the post path (M1-9): the approval card shows the findings as checks, `approvePost` refuses a post that
 * has a block or an unconfirmed warn (Polar), and the owner confirms a warn with a reason and an evidence link (`marketing_lint_acks`).
 * A block cannot be confirmed: the text must change. A changed text needs a new confirmation (the key is the wording).
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Post } from "../../db/schema";
import type { Session } from "../../auth";
import { assertCan } from "../../auth/can";
import { UserError, NotFound } from "../../crm/errors";
import { mutate, userActor, withTx } from "../../mutate";
import { ackKey, blocking, lintText, type Ack, type Finding } from "./lint";

const PRICE = /(?:€\s?\d[\d\s.,]*|\d[\d\s.,]*\s?(?:€|eur\b|euro|евро|eiro))/giu;

export function lintPostRow(p: Pick<Post, "business" | "caption" | "hashtags" | "format" | "brief" | "music">, o: { forAd?: boolean } = {}): Finding[] {
  return lintText({
    business: p.business, text: p.caption, hashtags: p.hashtags, allowedPrices: p.brief?.match(PRICE) ?? [],
    music: p.music ?? null, hasVideo: p.format === "reel", forAd: o.forAd ?? false,
  });
}

export async function postAcks(postId: string): Promise<Ack[]> {
  const rows = await db().select().from(schema.marketingLintAcks).where(and(eq(schema.marketingLintAcks.entityType, "post"), eq(schema.marketingLintAcks.entityId, postId)));
  return rows.map((r) => ({ ruleCode: r.ruleCode, term: r.term }));
}

export type PostLintReport = { findings: Finding[]; stopping: Finding[]; acks: Ack[] };
export async function lintPost(p: Post): Promise<PostLintReport> {
  const findings = lintPostRow(p);
  // M5-7: similarity to the observed texts of competitors (never lets a failure of the corpus stop the linter)
  try { findings.push(...(await (await import("../../competitors/copy-check")).copyFindings(p.business, p.caption))); } catch { /* no corpus, no finding */ }
  const acks = await postAcks(p.id);
  return { findings, acks, stopping: blocking(findings, p.business, acks) };
}

/** Called by approvePost: throws a readable error naming the first finding. */
export async function assertPostLint(p: Post): Promise<void> {
  const { stopping } = await lintPost(p);
  if (!stopping.length) return;
  const first = stopping[0];
  const more = stopping.length > 1 ? ` (и ещё ${stopping.length - 1})` : "";
  const how = first.level === "block" ? "Исправьте текст." : "Исправьте текст или подтвердите с причиной и ссылкой на источник (владелец).";
  throw new UserError(`Текст не прошёл проверку: ${first.message}${more}. ${how}`, 409);
}

/** Checks for the approval card (`approvals.checks`). */
export function lintChecks(findings: Finding[], acks: Ack[]): { label: string; ok: boolean }[] {
  const acked = new Set(acks.map((a) => ackKey(a.ruleCode, a.term)));
  return findings.filter((f) => f.level !== "info").map((f) => ({ label: `${f.level === "block" ? "Стоп" : "Проверьте"}: ${f.message}${f.level === "warn" && acked.has(ackKey(f.code, f.term)) ? " (подтверждено владельцем)" : ""}`, ok: f.level === "warn" && acked.has(ackKey(f.code, f.term)) }));
}

export async function ackLint(s: Session, postId: string, i: { ruleCode: string; term: string; reason: string; evidenceUrl: string }): Promise<void> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p || !s.businesses.includes(p.business)) throw new NotFound("Пост не найден.");
  if (s.role !== "owner") assertCan(s, "marketing.view_all", undefined, "Подтверждать предупреждения может только владелец.");
  const reason = i.reason.trim(), url = i.evidenceUrl.trim();
  if (reason.length < 10) throw new UserError("Напишите причину: хотя бы одно полное предложение.", 422);
  if (!/^https?:\/\/\S+\.\S+/i.test(url)) throw new UserError("Нужна ссылка на источник (https://…): без доказательства подтвердить нельзя.", 422);
  const f = lintPostRow(p).find((x) => x.code === i.ruleCode && ackKey(x.code, x.term) === ackKey(i.ruleCode, i.term));
  if (!f) throw new UserError("Этой формулировки в тексте уже нет.", 409);
  if (f.level !== "warn") throw new UserError(f.level === "block" ? "Это стоп-правило: его нельзя подтвердить, измените текст." : "Подтверждение не нужно.", 422);
  const term = f.term;
  await withTx(async (tx) => {
    await tx.insert(schema.marketingLintAcks).values({ entityType: "post", entityId: postId, ruleCode: f.code, term, reason: reason.slice(0, 500), evidenceUrl: url.slice(0, 500), ackedBy: s.userId })
      .onConflictDoUpdate({ target: [schema.marketingLintAcks.entityType, schema.marketingLintAcks.entityId, schema.marketingLintAcks.ruleCode, schema.marketingLintAcks.term], set: { reason: reason.slice(0, 500), evidenceUrl: url.slice(0, 500), ackedBy: s.userId, createdAt: new Date() } });
    await mutate(tx, { entityType: "post", entityId: postId, actor: userActor(s.userId), changes: { lint_ack: [null, `${f.code}:${term}`] } });
  });
}
