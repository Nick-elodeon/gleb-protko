/**
 * P9 «Финансы месяца», часть 1: категория расхода. Порядок: слово владельца (урок) → история подтверждённых расходов того же
 * поставщика → правила по названию → ИИ (видит только поставщика и список категорий, без сумм и заметок).
 * ИИ-ответ проверяется кодом: ключ обязан быть в `money.expenseCategories`. Применяет сам только на уровне 4 (по умолчанию — тень).
 */
import { z } from "zod";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Expense } from "@/lib/db/schema";
import { getSetting } from "@/lib/settings";
import { t as tl } from "@/i18n";
import { defineAgent } from "../define-agent";
import { runAgent } from "../run-agent";
import { SYSTEM, mutate, withTx } from "@/lib/mutate";
import { thresholds } from "../skills/finance-month/thresholds";

export type CategorySource = "lesson" | "history" | "rule" | "ai";
export type CategoryGuess = { key: string; source: CategorySource; confidence: number; runId?: string | null };

function whyText(source: CategorySource, supplier: string, category: string): string {
  switch (source) {
    case "lesson": return tl("decisions.fin.whyLesson", { supplier, category });
    case "history": return tl("decisions.fin.whyHistory", { supplier, category });
    case "rule": return tl("decisions.fin.whyRule", { supplier, category });
    default: return tl("decisions.fin.whyAi", { supplier, category });
  }
}
export const FIN_AGENT_CATEGORY = "expense_categorizer";
export const normSupplier = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Правила по названию поставщика (ключ категории → шаблон). Ключ должен существовать в справочнике, иначе правило молчит. */
const NAME_RULES: [string, RegExp][] = [
  ["marketing", /\b(meta|facebook|instagram|google ads|adwords|tiktok ads|mailchimp)\b/i],
  ["software", /\b(adobe|canva|notion|figma|vercel|github|openai|anthropic|hetzner|digitalocean|aws|zoom|dropbox|google workspace|microsoft 365)\b/i],
  ["transport", /\b(omniva|dpd|venipak|latvijas pasts|bolt|uber|circle k|neste|viada|dhl|ups|fedex)\b/i],
  ["utilities", /\b(tele2|lmt|bite|latvenergo|rigas udens|elektrum|balticom|rigas siltums)\b/i],
  ["rent", /\b(rent|noma|аренд\w*)\b/i],
  ["taxes", /\b(vid|vsaoi|valsts kase|nodok\w*|налог\w*)\b/i],
  ["materials", /\b(ikea|jysk|ткан\w*|fabric|textil\w*|silta|furnitura)\b/i],
];

const Input = z.object({ expenseId: z.string().uuid() });
const Output = z.object({
  category: z.string().max(40).nullable().describe("one key of `categories` in the facts, or null when unsure"),
  confidencePct: z.number().int().min(0).max(100),
});
export const CATEGORIZER_RULES = [
  "You pick the expense category for ONE supplier name of a small business (curtain sewing and a recovery studio).",
  "You see only the supplier name and the category list: no amounts, no notes, no receipt. Never guess from an amount.",
  "category must be exactly one key from `categories`, otherwise null. Prefer null to a wrong key; `other` only when nothing fits.",
  "Follow `owner_rules` first: they are the owner's own decisions about suppliers.",
  "If the name looks like a private person, return null.",
].join("\n");

export const categorizerAgent = defineAgent({
  key: FIN_AGENT_CATEGORY, version: 1, title: "Expense category",
  purpose: "Pick the category of an expense by the supplier name from the owner's category list, or null.",
  model: "fast", feature: "finance", input: Input, output: Output, instructions: CATEGORIZER_RULES,
  budgetHint: { maxOutputTokens: 200, timeoutMs: 25_000 }, manualStep: false, approval: null,
  async context(_e, input) {
    const [e] = await db().select({ supplier: schema.expenses.supplier, business: schema.expenses.business }).from(schema.expenses).where(eq(schema.expenses.id, input.expenseId));
    const cats = await getSetting("money.expenseCategories");
    return { business: e?.business ?? null, classes: ["C1"], facts: { supplier: (e?.supplier ?? "").slice(0, 120), categories: cats.map((c) => ({ key: c.key, label: c.label })) } };
  },
  validate(out, ctx) {
    const keys = ((ctx.facts as { categories?: { key: string }[] }).categories ?? []).map((c) => c.key);
    return out.category && !keys.includes(out.category) ? [`category ${out.category} is not in the list`] : [];
  },
});

/** Префикс урока про поставщика: по нему код находит и заменяет прежний урок и читает ответ. Текст — через i18n. */
export const lessonPrefix = (supplier: string) => tl("decisions.fin.lessonPrefix", { supplier: supplier.trim().slice(0, 80) });

/** Урок владельца про поставщика → ключ категории (по названию из справочника). */
export async function lessonCategory(supplier: string, business: Expense["business"]): Promise<string | null> {
  const prefix = lessonPrefix(supplier);
  const rows = await db().select({ rule: schema.designLessons.rule }).from(schema.designLessons).where(and(
    eq(schema.designLessons.status, "active"), eq(schema.designLessons.area, "finance"),
    business ? or(eq(schema.designLessons.business, business), isNull(schema.designLessons.business)) : undefined,
    sql`${schema.designLessons.rule} like ${prefix.replace(/[\\%_]/g, "\\$&") + "%"}`,
  )).orderBy(desc(schema.designLessons.updatedAt)).limit(1);
  if (!rows[0]) return null;
  const label = rows[0].rule.slice(prefix.length).trim();
  return (await getSetting("money.expenseCategories")).find((c) => c.label === label)?.key ?? null;
}

/** Самая частая подтверждённая категория поставщика (его же расходы, где владелец сам выбрал категорию). */
export async function historyCategory(supplier: string, excludeId: string | null): Promise<string | null> {
  const n = normSupplier(supplier);
  if (!n) return null;
  const rows = await db().select({ id: schema.expenses.id, supplier: schema.expenses.supplier, category: schema.expenses.category })
    .from(schema.expenses).where(and(eq(schema.expenses.status, "confirmed"), sql`${schema.expenses.supplier} <> ''`)).orderBy(desc(schema.expenses.createdAt)).limit(2000);
  const count = new Map<string, number>();
  for (const r of rows) if (r.id !== excludeId && normSupplier(r.supplier) === n) count.set(r.category, (count.get(r.category) ?? 0) + 1);
  const [best] = [...count.entries()].filter(([c]) => c !== "other").sort((a, b) => b[1] - a[1]);
  return best && best[1] >= thresholds.historyMinConfirmed ? best[0] : null;
}

export function ruleCategory(supplier: string, keys: string[]): string | null {
  for (const [key, re] of NAME_RULES) if (keys.includes(key) && re.test(supplier)) return key;
  return null;
}

/** Предложить категорию расходу. null — не знаем (человек выберет сам). */
export async function guessCategory(e: Pick<Expense, "id" | "supplier" | "business">, opts: { useAi?: boolean } = {}): Promise<CategoryGuess | null> {
  const supplier = e.supplier.trim();
  if (!supplier) return null;
  const keys = (await getSetting("money.expenseCategories")).map((c) => c.key);
  const lesson = await lessonCategory(supplier, e.business);
  if (lesson && keys.includes(lesson)) return { key: lesson, source: "lesson", confidence: 1 };
  const hist = await historyCategory(supplier, e.id);
  if (hist && keys.includes(hist)) return { key: hist, source: "history", confidence: 0.95 };
  const rule = ruleCategory(supplier, keys);
  if (rule) return { key: rule, source: "rule", confidence: 0.85 };
  if (opts.useAi === false) return null;
  const r = await runAgent<z.infer<typeof Input>, z.infer<typeof Output>>(FIN_AGENT_CATEGORY, { type: "expense", id: e.id }, { expenseId: e.id }, SYSTEM, {
    idempotencyKey: `finance.category:${e.id}:${normSupplier(supplier)}`, business: e.business, noManualStep: true,
  });
  const o = r.mode === "ai" ? r.output : undefined;
  if (!o?.category || !keys.includes(o.category) || o.confidencePct < thresholds.minConfidencePct) return null;
  return { key: o.category, source: "ai", confidence: o.confidencePct / 100, runId: r.runId };
}

/** `more` — за этот запуск разобраны не все расходы месяца (упёрлись в `limit`): продолжение — следующей порцией. */
export type CategorizeRun = { looked: number; proposed: number; applied: number; shadow: number; skipped: number; more?: boolean };

/** Расходы месяца, у которых ещё нет предложения категории: предложить; на уровне 4 — поставить самой «Прочее» → найденная. */
export async function categorizeMonth(period: string, now = new Date(), opts: { useAi?: boolean; limit?: number } = {}): Promise<CategorizeRun> {
  const out: CategorizeRun = { looked: 0, proposed: 0, applied: 0, shadow: 0, skipped: 0 };
  const limit = Math.max(0, Math.min(opts.limit ?? thresholds.maxPerRun, thresholds.maxPerRun));
  const { proposeAction } = await import("../loop/proposals");
  // Расходы, по которым предложение уже есть, не берём: иначе следующая порция снова спросит модель о тех же.
  const rows = await db().select().from(schema.expenses).where(and(
    inArray(schema.expenses.status, ["draft", "needs_approval", "confirmed"]), sql`to_char(${schema.expenses.spentOn}, 'YYYY-MM') = ${period}`, sql`${schema.expenses.supplier} <> ''`,
    sql`not exists (select 1 from ai_proposals p where p.dedupe_key = 'finance.category:' || ${schema.expenses.id}::text)`,
  )).orderBy(schema.expenses.createdAt).limit(thresholds.maxPerRun * 3);
  const keys = (await getSetting("money.expenseCategories")).map((c) => c.key);
  for (const [i, e] of rows.entries()) {
    if (out.looked >= limit) { out.more = rows.slice(i).some((r) => !(r.status === "confirmed" && r.category !== "other")); break; }
    // уже решено человеком: подтверждённый расход с настоящей категорией не трогаем
    if (e.status === "confirmed" && e.category !== "other") { out.skipped++; continue; }
    out.looked++;
    const g = await guessCategory(e, opts);
    if (!g || g.key === e.category) { out.skipped++; continue; }
    const label = (await getSetting("money.expenseCategories")).find((c) => c.key === g.key)?.label ?? g.key;
    const r = await proposeAction({
      agentKey: FIN_AGENT_CATEGORY, fn: "finance.category", business: e.business, subject: { type: "expense", id: e.id }, source: g.source === "ai" ? "ai" : "rule",
      effect: "internal", risk: "low", reversible: true, aiRunId: g.runId ?? null, confidence: g.confidence,
      facts: { supplier: e.supplier, from: e.category, source: g.source }, payload: { title: tl("decisions.fin.categoryTitle", { supplier: e.supplier, category: label }), category: g.key, from: e.category, source: g.source },
      why: whyText(g.source, e.supplier, label), dedupeKey: `finance.category:${e.id}`, now,
    });
    if (!r.created || !r.proposal) { out.skipped++; continue; }
    out.proposed++;
    if (r.status === "shadow") out.shadow++;
    if (r.autoExecute && keys.includes(g.key)) { if (await applyCategory(e.id, g.key, r.proposal.id, now)) out.applied++; }
    else if (r.status === "pending" || r.status === "shadow") await prefill(e, g.key);
  }
  return out;
}

/** Предложение видно в форме расхода только когда оно не «тень»: поле `suggestion.category` (пустое поле владельца не трогаем). */
async function prefill(e: Expense, key: string): Promise<void> {
  const { tierFor } = await import("../loop/autonomy");
  if ((await tierFor("finance.category", e.business)).tier <= 1) return;
  if (e.status === "confirmed") return;
  await db().update(schema.expenses).set({ suggestion: { ...(e.suggestion ?? {}), category: key } }).where(and(eq(schema.expenses.id, e.id), inArray(schema.expenses.status, ["draft", "needs_approval"])));
}

/** Уровень 4: ИИ ставит категорию сам. Только в открытом месяце и только пока человек её не выбрал (draft или «Прочее»). */
export async function applyCategory(expenseId: string, key: string, proposalId: string, now = new Date()): Promise<boolean> {
  const { assertPeriodOpen } = await import("@/lib/reports/freeze");
  try {
    return await withTx(async (tx) => {
      const [cur] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, expenseId)).for("update");
      if (!cur || (cur.status === "confirmed" && cur.category !== "other") || cur.status === "void" || cur.status === "rejected") return false;
      await assertPeriodOpen(tx, cur.spentOn, "expense");
      await tx.update(schema.expenses).set({ category: key }).where(eq(schema.expenses.id, expenseId));
      await mutate(tx, { entityType: "expense", entityId: expenseId, action: "update", actor: SYSTEM, changes: { category: [cur.category, key], aiProposal: [null, proposalId] } });
      await tx.update(schema.aiProposals).set({ outcome: { checks: [], final: "n/a", note: tl("decisions.fin.appliedNote", { category: key }), applied: true } as never, updatedAt: now }).where(eq(schema.aiProposals.id, proposalId));
      return true;
    });
  } catch { return false; }
}
