/**
 * P9, часть 2: правка категории владельцем → урок (`design_lessons`, area = finance) и итог предложения.
 * Без правки файла расходов: сверка идёт по подтверждённым расходам, на которые есть предложение `finance.category`
 * (ежедневный job `finance`, а также при сборке отчёта месяца).
 *   совпало          → предложение «принято» (тень: «совпало»)
 *   поставил другое  → урок «поставщик X — категория Y» (владелец: сразу действует; менеджер: ждёт «Да»), прежний урок про поставщика архивируется
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AiProposal } from "@/lib/db/schema";
import { getSetting } from "@/lib/settings";
import { t as tl } from "@/i18n";
import { createLesson, archiveLesson } from "../loop/lessons";
import { lessonPrefix } from "./categorize";

export type LearnRun = { checked: number; same: number; corrected: number; lessons: number };

const finalCategory = (e: { category: string } | undefined) => e?.category ?? null;

/** Сверить предложения категорий с тем, что поставил человек. Повтор безопасен. */
export async function learnFromEdits(now = new Date()): Promise<LearnRun> {
  const out: LearnRun = { checked: 0, same: 0, corrected: 0, lessons: 0 };
  const props = await db().select().from(schema.aiProposals).where(and(
    eq(schema.aiProposals.fn, "finance.category"), inArray(schema.aiProposals.status, ["shadow", "pending", "executing"]), sql`${schema.aiProposals.subjectId} is not null`,
  )).limit(500);
  const cats = await getSetting("money.expenseCategories");
  for (const p of props) {
    const [e] = await db().select().from(schema.expenses).where(eq(schema.expenses.id, p.subjectId!));
    if (!e || e.status !== "confirmed" || !e.confirmedBy) continue; // человек ещё не подтвердил
    out.checked++;
    const want = (p.payload as { category?: string }).category ?? null;
    const final = finalCategory(e);
    const [by] = await db().select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, e.confirmedBy));
    if (final === want) { await settle(p, "same", e.confirmedBy, null, now); out.same++; continue; }
    out.corrected++;
    const label = cats.find((c) => c.key === final)?.label;
    let lessonId: string | null = null;
    if (label && e.supplier.trim() && final !== "other") {
      lessonId = await rememberSupplier(e.supplier, label, e.business, e.confirmedBy, by?.role === "owner", p.id, now);
      if (lessonId) out.lessons++;
    }
    await settle(p, "edited", e.confirmedBy, { category: final }, now, lessonId);
  }
  return out;
}

/** Урок «поставщик → категория». Прежний урок про этого поставщика архивируется (последнее слово владельца). */
export async function rememberSupplier(supplier: string, label: string, business: "polar" | "homestory" | null, userId: string | null, ownerDirect: boolean, proposalId: string | null, now = new Date()): Promise<string | null> {
  const prefix = lessonPrefix(supplier);
  const rule = `${prefix} ${label}`.trim();
  const old = await db().select({ id: schema.designLessons.id, rule: schema.designLessons.rule }).from(schema.designLessons).where(and(eq(schema.designLessons.area, "finance"), inArray(schema.designLessons.status, ["active", "candidate"])));
  for (const o of old) if (o.rule.startsWith(prefix) && o.rule !== rule) await archiveLesson(o.id, userId, now);
  const l = await createLesson({
    business, area: "finance", rule, kind: "rule", agentKeys: ["expense_categorizer"], fns: ["finance.category"], polarity: "do",
    sourceProposalId: proposalId, ownerDirect, createdBy: userId,
  }, now);
  return l.id;
}

async function settle(p: AiProposal, how: "same" | "edited", by: string, edit: Record<string, unknown> | null, now: Date, lessonId: string | null = null) {
  const matched = how === "same";
  const prev = (p.outcome ?? { checks: [], final: "n/a" }) as Record<string, unknown>;
  const outcome = { ...prev, checks: [], final: "n/a", note: matched ? tl("decisions.fin.shadowSame") : tl("decisions.fin.shadowCorrected"), shadow: { matched, by: "expenses", comparedAt: now.toISOString() }, ...(lessonId ? { lessonId } : {}) };
  await db().update(schema.aiProposals).set({
    status: matched ? "approved" : "edited", decidedBy: by, decidedVia: "expense", decidedAt: now, decisionEdit: edit, outcome: outcome as never, updatedAt: now,
  }).where(and(eq(schema.aiProposals.id, p.id), inArray(schema.aiProposals.status, ["shadow", "pending", "executing"])));
}

/** Тень по категориям: что предложил бы ИИ и что поставил человек (для экрана «Что бы сделал ИИ» и брифа). */
export async function categoryShadowReport(days = 30, now = new Date()): Promise<{ suggested: number; same: number; corrected: number; open: number; rows: { expenseId: string; supplier: string; suggested: string; final: string | null }[] }> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const props = await db().select().from(schema.aiProposals).where(and(eq(schema.aiProposals.fn, "finance.category"), sql`${schema.aiProposals.createdAt} >= ${since.toISOString()}::timestamptz`));
  const rows: { expenseId: string; supplier: string; suggested: string; final: string | null }[] = [];
  let same = 0, corrected = 0, open = 0;
  for (const p of props) {
    const [e] = p.subjectId ? await db().select().from(schema.expenses).where(eq(schema.expenses.id, p.subjectId)) : [];
    const suggested = String((p.payload as { category?: string }).category ?? "");
    const final = e?.status === "confirmed" ? e.category : null;
    if (final === null) open++; else if (final === suggested) same++; else corrected++;
    rows.push({ expenseId: p.subjectId ?? "", supplier: e?.supplier ?? "", suggested, final });
  }
  return { suggested: props.length, same, corrected, open, rows };
}
