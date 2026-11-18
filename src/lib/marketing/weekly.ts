/**
 * Недельный отчёт маркетинга (M3-5, D-35 «один генератор, факт-лист всегда»; Telegram тип 9, M3-9). Code builds the fact list of the
 * last full week (Mon–Sun, Riga) per business; `marketing_weekly` (main model) turns it into 3–5 sentences with `{f:id}` references
 * only; the server substitutes and checks (render.ts). No key / no budget / a rejected answer → the template from the same facts.
 * One report per business and week (`marketing_weekly_reports`), then one message to the people of that business with `ads.read`.
 */
import { z } from "zod";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { defineAgent } from "@/lib/ai/define-agent";
import { SYSTEM } from "@/lib/mutate";
import { adsTotals } from "@/lib/ads/repo";
import { budgetAllows } from "./ai/budget";
import { pctChange } from "./ai/facts";
import { formatFact, renderWithFacts, type Fact } from "./ai/render";

const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday of the last full week before `now` (Riga calendar ≈ UTC date at 08:40). */
export function lastWeekStart(now: Date): string {
  const today = now.toISOString().slice(0, 10);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = Monday
  return dayAdd(today, -dow - 7);
}

export async function weeklyFacts(business: Business, weekStart: string): Promise<Fact[]> {
  const weekEnd = dayAdd(weekStart, 6), prevStart = dayAdd(weekStart, -7), prevEnd = dayAdd(weekStart, -1);
  const scope = { biz: [business], unassigned: false };
  const [cur, prev] = await Promise.all([adsTotals(scope, weekStart, weekEnd), adsTotals(scope, prevStart, prevEnd)]);
  const from = new Date(`${weekStart}T00:00:00Z`), to = new Date(`${dayAdd(weekEnd, 1)}T00:00:00Z`);
  const A = schema.adsActions;
  const acts = await db().select({ status: A.status, v7: A.verify7d, v3: A.verify3d }).from(A).where(and(eq(A.business, business), gte(A.createdAt, from), lt(A.createdAt, to), inArray(A.status, ["ok", "reverted", "failed", "unknown"])));
  const [cards] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.marketingCards).where(and(eq(schema.marketingCards.business, business), eq(schema.marketingCards.status, "active")));
  const facts: Fact[] = [];
  let i = 0;
  const f = (label: string, value: number | string, unit: Fact["unit"]) => facts.push({ id: `f${++i}`, label, value, unit });
  f("Неделя с", weekStart, "date"); f("Неделя по", weekEnd, "date");
  f("Потрачено за неделю", cur.spendCents, "cents");
  f("Потрачено неделей раньше", prev.spendCents, "cents");
  const ch = pctChange(cur.spendCents, prev.spendCents); if (ch != null) f("Изменение расхода, %", ch, "pct");
  f("Заявок по данным платформы", cur.leads, "count");
  f("Заявок неделей раньше", prev.leads, "count");
  if (cur.leads > 0) f("Цена заявки по платформе", Math.round(cur.spendCents / cur.leads), "cents");
  f("Кликов", cur.clicks, "count");
  f("Изменений в кабинетах выполнено", acts.filter((a) => a.status === "ok" || a.status === "reverted").length, "count");
  const unknown = acts.filter((a) => a.status === "unknown").length; if (unknown) f("Изменений с неизвестным результатом", unknown, "count");
  f("Рекомендаций в работе", cards?.n ?? 0, "count");
  return facts;
}

/** The deterministic text (also the fallback). Numbers come from the same facts. */
export function weeklyTemplate(facts: Fact[]): string {
  const v = (label: string) => { const x = facts.find((f) => f.label === label); return x ? formatFact(x) : null; };
  const parts = [
    `За неделю потрачено ${v("Потрачено за неделю")}${v("Изменение расхода, %") ? ` (${v("Изменение расхода, %")} к прошлой неделе)` : ""}.`,
    `Заявок по данным платформы: ${v("Заявок по данным платформы")}${v("Цена заявки по платформе") ? `, цена заявки ${v("Цена заявки по платформе")}` : ""}.`,
    `Изменений в кабинетах: ${v("Изменений в кабинетах выполнено")}${v("Изменений с неизвестным результатом") ? `, с неизвестным результатом: ${v("Изменений с неизвестным результатом")} — проверьте в панели` : ""}.`,
    `Рекомендаций в работе: ${v("Рекомендаций в работе")}.`,
  ];
  return parts.join(" ");
}

const Out = z.object({ text: z.string().min(20).max(900) });
export const marketingWeeklyAgent = defineAgent<{ business: Business; weekStart: string }, z.infer<typeof Out>>({
  key: "marketing_weekly", version: 1, title: "Недельная сводка маркетинга", purpose: "Сводка недели рекламы бизнеса для владельца: 3–5 предложений.",
  input: z.object({ business: z.enum(["polar", "homestory"]), weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), output: Out, model: "main", feature: "marketing.weekly", manualStep: false,
  instructions: "По-русски, 3–5 предложений, без жаргона. Ни одной цифры и числа словами: только ссылки {f:f3} на факты. Не советуй действий с бюджетом и не давай ссылок.",
  async context(_e, input) {
    const facts = await weeklyFacts(input.business, input.weekStart);
    return { facts: { business: input.business, facts: facts.map((f) => ({ id: f.id, label: f.label, value: f.value, unit: f.unit })) }, business: input.business, classes: ["C1"] };
  },
  validate(out, ctx) {
    const r = renderWithFacts(out.text, (ctx.facts as { facts: Fact[] }).facts, { proposal: null, maxLen: 900 });
    return r.ok ? [] : r.issues;
  },
});

export async function buildWeekly(business: Business, now = new Date()): Promise<{ text: string; mode: "ai" | "template"; weekStart: string }> {
  const weekStart = lastWeekStart(now);
  const [ex] = await db().select().from(schema.marketingWeeklyReports).where(and(eq(schema.marketingWeeklyReports.business, business), eq(schema.marketingWeeklyReports.weekStart, weekStart)));
  if (ex) return { text: ex.text, mode: ex.mode, weekStart };
  const facts = await weeklyFacts(business, weekStart);
  let text = weeklyTemplate(facts), mode: "ai" | "template" = "template", aiRunId: string | null = null;
  if ((await budgetAllows(business, "marketing.weekly", 5, now)).ok) {
    const { runAgent } = await import("@/lib/ai/run-agent");
    const r = await runAgent<{ business: Business; weekStart: string }, z.infer<typeof Out>>("marketing_weekly", { type: "marketing_weekly", id: `${business}:${weekStart}` }, { business, weekStart }, SYSTEM, { business, noManualStep: true, idempotencyKey: `weekly:${business}:${weekStart}` });
    aiRunId = r.runId;
    if (r.mode === "ai" && r.output) {
      const rr = renderWithFacts(r.output.text, facts, { proposal: null, maxLen: 900 });
      if (rr.ok) { text = rr.text; mode = "ai"; }
    }
  }
  await db().insert(schema.marketingWeeklyReports).values({ business, weekStart, facts: facts.map((f) => ({ id: f.id, label: f.label, value: f.value, unit: f.unit })), text, mode, aiRunId }).onConflictDoNothing();
  return { text, mode, weekStart };
}

/** Monday job: one report and one Telegram message (type 9) per business with ad data. */
export async function runWeeklyReports(now = new Date()): Promise<{ business: Business; mode: string; sent: number }[]> {
  const out: { business: Business; mode: string; sent: number }[] = [];
  const { sendMarketing } = await import("./notify/send");
  const T = await import("./notify/templates");
  for (const business of ["polar", "homestory"] as Business[]) {
    const w = await buildWeekly(business, now);
    // M3-8: the weekly brief (≤ 3 hypotheses → Lab ideas) and the shooting request travel with the same message
    let shootRequest: string | null = null;
    const { loadFeatureFlags } = await import("@/lib/auth/flags");
    if ((await loadFeatureFlags())["ads.creatives"] === true) {
      try {
        const { weeklyBrief, publishBrief } = await import("./creative/brief");
        const today = now.toISOString().slice(0, 10);
        const b = await weeklyBrief(business, today);
        shootRequest = (await publishBrief(business, today, b.brief)).shootLine;
      } catch (e) { console.error("[marketing.weekly] brief", (e as Error).message); }
    }
    const r = await sendMarketing({ ...T.weeklyReport(business, w.text, { shootRequest }), business, dedupeKey: `mkt:weekly:${business}:${w.weekStart}`, now });
    out.push({ business, mode: w.mode, sent: r.created.length });
  }
  return out;
}
