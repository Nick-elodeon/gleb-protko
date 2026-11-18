/**
 * Бриф недели и запрос съёмки (M3-8, MARKETING-PLAN J.5, `09` §5.7). Code collects the fact list (slices, fatigue, gaps of the pool);
 * `creative_brief` (main) proposes ≤ 3 hypotheses with ONE variable each, a test budget ≤ 15 € and a criterion, plus a shooting request
 * by shot ids. Validator: every number of the text is in the fact list, every shot id is in the catalogue. No key / no budget / a
 * rejected answer → the deterministic brief (gaps → shots, strong slices → «проверить на новом концепте»). Hypotheses go to the Lab as
 * ideas (the owner turns them into experiments); the shooting request goes with the weekly Telegram message (type 9). Nothing is published.
 */
import { z } from "zod";
import type { Business } from "@/lib/db/schema";
import { defineAgent } from "@/lib/ai/define-agent";
import { SYSTEM, withTx } from "@/lib/mutate";
import { budgetAllows } from "../ai/budget";
import { fatigue, gaps, loadCreatives, tagSlices } from "./analytics";
import { SHOTS, TAG_FIELDS } from "./catalog";

export const BRIEF_MAX_BUDGET_CENTS = 1500;

export type BriefFacts = {
  business: Business;
  slices: { dim: string; value: string; creatives: number; ctrPct: number | null }[];
  fatigue: { ad: string; ageDays: number; frequency: number; ctrDropPct: number }[];
  gaps: { angle: string; shots: string[] }[];
};
const Hyp = z.object({ title: z.string().min(5).max(160), variable: z.enum(TAG_FIELDS), change: z.string().min(3).max(160), budgetCents: z.number().int().min(100).max(BRIEF_MAX_BUDGET_CENTS), criterion: z.string().min(5).max(200) });
const Out = z.object({ hypotheses: z.array(Hyp).max(3), shoot: z.array(z.object({ shotId: z.string(), count: z.number().int().min(1).max(10) })).max(6) });
export type Brief = z.infer<typeof Out>;

export async function briefFacts(business: Business, today: string): Promise<BriefFacts> {
  const cs = await loadCreatives(business, today);
  return {
    business,
    slices: tagSlices(cs).filter((s) => s.status === "enough").map((s) => ({ dim: s.dim, value: s.value, creatives: s.creatives, ctrPct: s.ctrRatio != null ? Math.round(s.ctrRatio * 100) : null })),
    fatigue: fatigue(cs).map((f) => ({ ad: f.adName, ageDays: f.ageDays, frequency: f.frequency, ctrDropPct: f.ctrDropPct })),
    gaps: gaps(business, cs).slice(0, 4),
  };
}

/** Numbers allowed in the brief: those of the facts, the counts of shots, the budgets in euros (≤ 15) and the 8-week lesson term. */
function allowedNumbers(f: BriefFacts, out: Brief): Set<string> {
  const s = new Set<string>(["1", "2", "3", "8"]);
  const add = (v: unknown) => { if (typeof v === "number") { s.add(String(v)); s.add(String(v).replace(".", ",")); } };
  for (const x of f.slices) { add(x.creatives); add(x.ctrPct); }
  for (const x of f.fatigue) { add(x.ageDays); add(x.frequency); add(x.ctrDropPct); }
  for (const h of out.hypotheses) { add(h.budgetCents / 100); add(Math.round(h.budgetCents / 100)); }
  for (const x of out.shoot) add(x.count);
  return s;
}

export function validateBrief(out: Brief, f: BriefFacts): string[] {
  const issues: string[] = [];
  const ok = allowedNumbers(f, out);
  const texts = out.hypotheses.flatMap((h) => [h.title, h.change, h.criterion]);
  for (const t of texts) for (const n of t.replace(/[A-Z]-\d{2}/g, " ").match(/\d+(?:[.,]\d+)?/g) ?? []) if (!ok.has(n)) issues.push(`Число ${n} не из факт-листа`);
  for (const x of out.shoot) if (!SHOTS[x.shotId]) issues.push(`Шот ${x.shotId} не из справочника`);
  for (const t of texts) for (const id of t.match(/\b[PH]-\d{2}\b/g) ?? []) if (!SHOTS[id]) issues.push(`Шот ${id} не из справочника`);
  return issues;
}

/** The brief without AI (also the fallback). */
export function templateBrief(f: BriefFacts): Brief {
  const shoot = f.gaps.flatMap((g) => g.shots.slice(0, 1).map((shotId) => ({ shotId, count: 2 }))).slice(0, 3);
  const best = [...f.slices].filter((s) => (s.ctrPct ?? 0) >= 120).sort((a, b) => (b.ctrPct ?? 0) - (a.ctrPct ?? 0))[0];
  const hypotheses: Brief["hypotheses"] = best ? [{
    title: `Повторить ${best.value} на новом концепте`, variable: (best.dim === "hookType" ? "hook_type" : best.dim === "langText" ? "lang_text" : best.dim) as Brief["hypotheses"][number]["variable"],
    change: `новый концепт с тем же значением ${best.value}`, budgetCents: BRIEF_MAX_BUDGET_CENTS, criterion: "кликабельность не ниже медианы аккаунта на стадии 1",
  }] : [];
  return { hypotheses, shoot };
}

export const creativeBriefAgent = defineAgent<{ business: Business; today: string }, Brief>({
  key: "creative_brief", version: 1, title: "Бриф недели", purpose: "До трёх гипотез на неделю (одна переменная, бюджет теста до 15 €, критерий) и запрос съёмки по ID шотов.",
  input: z.object({ business: z.enum(["polar", "homestory"]), today: z.string() }), output: Out, model: "main", feature: "marketing.creative", manualStep: false,
  instructions: "По-русски. Не больше трёх гипотез, в каждой меняется ОДНА переменная. Числа — только из фактов. ID шотов — только из списка shots. Без людей, лиц, «до/после» тела, обещаний здоровья и сравнений с конкурентами.",
  async context(_e, input) {
    const f = await briefFacts(input.business, input.today);
    return { facts: { ...f, shots: SHOTS }, business: input.business, classes: ["C1"] };
  },
  validate(out, ctx) { return validateBrief(out, ctx.facts as unknown as BriefFacts); },
});

export async function weeklyBrief(business: Business, today: string): Promise<{ brief: Brief; mode: "ai" | "template"; facts: BriefFacts }> {
  const facts = await briefFacts(business, today);
  if ((await budgetAllows(business, "marketing.creative", 5)).ok) {
    const { runAgent } = await import("@/lib/ai/run-agent");
    const r = await runAgent<{ business: Business; today: string }, Brief>("creative_brief", { type: "creative_brief", id: `${business}:${today}` }, { business, today }, SYSTEM, { business, noManualStep: true, idempotencyKey: `brief:${business}:${today}` });
    if (r.mode === "ai" && r.output && !validateBrief(r.output, facts).length) return { brief: r.output, mode: "ai", facts };
  }
  return { brief: templateBrief(facts), mode: "template", facts };
}

/** Hypotheses → Lab ideas (deduplicated by week); returns the shooting request line for Telegram type 9. */
export async function publishBrief(business: Business, today: string, b: Brief): Promise<{ ideas: number; shootLine: string | null }> {
  const { createIdea } = await import("@/lib/lab/experiments");
  const { schema } = await import("@/lib/db");
  const { and, eq, sql } = await import("drizzle-orm");
  let ideas = 0;
  await withTx(async (tx) => {
    for (const h of b.hypotheses) {
      const ref = `brief:${business}:${today}:${h.title.slice(0, 40)}`;
      const [dup] = await tx.select({ id: schema.labItems.id }).from(schema.labItems).where(and(eq(schema.labItems.kind, "idea"), sql`${schema.labItems.data}->>'source_ref' = ${ref}`));
      if (dup) continue;
      await createIdea(tx, { title: h.title, business, sourceKind: "data", sourceRef: ref, body: `Меняем одно: ${h.variable} → ${h.change}.\nБюджет теста: ${(h.budgetCents / 100).toFixed(0)} €.\nКритерий: ${h.criterion}.\nЭто гипотеза по креативной аналитике, причина не доказана.` }, SYSTEM);
      ideas++;
    }
  });
  const shootLine = b.shoot.length ? b.shoot.map((x) => `${x.count} × ${x.shotId} (${SHOTS[x.shotId]})`).join(", ") : null;
  return { ideas, shootLine };
}
