/**
 * Persistence of the AI analysis: one `marketing_analyses` row per run, ideas / hypotheses in `marketing_insight_items`
 * (kept across runs by `fingerprint`, the owner's status survives a re-run). «Принять» may open an idea in the Lab (reuse, no parallel board).
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db, schema } from "@/lib/db";
import type { Business, InsightScope, InsightStatus, MarketingAnalysis, MarketingInsightItem } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { withTx, userActor } from "@/lib/mutate";
import { HypothesisBody, IdeaBody, type AnalysisSummary, type InsightFacts } from "./types";

export type NewItem = { kind: "idea" | "hypothesis"; fingerprint: string; business: Business | null; title: string; body: IdeaBody | HypothesisBody; channel: string; priority: "high" | "medium" | "low"; source: "ai" | "rules" };

export const aiFingerprint = (kind: string, title: string): string => `ai:${kind}:${createHash("sha1").update(title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()).digest("hex").slice(0, 12)}`;

export function itemsFromRules(r: { ideas: { fingerprint: string; business: Business | null; body: IdeaBody }[]; hypotheses: { fingerprint: string; business: Business | null; body: HypothesisBody }[] }): NewItem[] {
  return [
    ...r.ideas.map((x): NewItem => ({ kind: "idea", fingerprint: x.fingerprint, business: x.business, title: x.body.title, body: x.body, channel: x.body.channel, priority: x.body.impact, source: "rules" })),
    ...r.hypotheses.map((x): NewItem => ({ kind: "hypothesis", fingerprint: x.fingerprint, business: x.business, title: x.body.title, body: x.body, channel: x.body.channel, priority: x.body.priority, source: "rules" })),
  ];
}
export function itemsFromAi(scope: InsightScope, o: { ideas: IdeaBody[]; hypotheses: HypothesisBody[] }): NewItem[] {
  const business = scope === "all" ? null : scope;
  return [
    ...o.ideas.map((x): NewItem => ({ kind: "idea", fingerprint: aiFingerprint("idea", x.title), business, title: x.title, body: x, channel: x.channel, priority: x.impact, source: "ai" })),
    ...o.hypotheses.map((x): NewItem => ({ kind: "hypothesis", fingerprint: aiFingerprint("hyp", x.title), business, title: x.title, body: x, channel: x.channel, priority: x.priority, source: "ai" })),
  ];
}

export async function saveAnalysis(a: {
  scope: InsightScope; facts: InsightFacts; summary: AnalysisSummary; mode: "ai" | "rules"; note: string; trigger: "manual" | "schedule"; aiRunId: string | null; items: NewItem[];
}): Promise<MarketingAnalysis> {
  return db().transaction(async (tx) => {
    const [row] = await tx.insert(schema.marketingAnalyses).values({
      scope: a.scope, periodFrom: a.facts.from, periodTo: a.facts.to, days: a.facts.days, summary: a.summary as unknown as Record<string, unknown>,
      facts: a.facts as unknown as Record<string, unknown>, mode: a.mode, note: a.note, trigger: a.trigger, aiRunId: a.aiRunId,
    }).returning();
    const I = schema.marketingInsightItems;
    // untouched `new` items of this scope that the run did not repeat leave the list (they stay in the table)
    await tx.update(I).set({ current: false }).where(and(eq(I.scope, a.scope), eq(I.status, "new")));
    for (const it of a.items) {
      await tx.insert(I).values({
        scope: a.scope, business: it.business, kind: it.kind, fingerprint: it.fingerprint, title: it.title, body: it.body as unknown as Record<string, unknown>,
        channel: it.channel, priority: it.priority, source: it.source, analysisId: row.id,
      }).onConflictDoUpdate({
        target: [I.scope, I.fingerprint],
        // the text of an untouched item is refreshed; a decided one keeps what the owner saw
        set: { current: true, analysisId: row.id, updatedAt: new Date(), title: sql`case when ${I.status} = 'new' then excluded.title else ${I.title} end`, body: sql`case when ${I.status} = 'new' then excluded.body else ${I.body} end`, priority: sql`case when ${I.status} = 'new' then excluded.priority else ${I.priority} end`, channel: sql`case when ${I.status} = 'new' then excluded.channel else ${I.channel} end` },
      });
    }
    return row;
  });
}

export async function latestAnalysis(scope: InsightScope): Promise<MarketingAnalysis | null> {
  const [r] = await db().select().from(schema.marketingAnalyses).where(eq(schema.marketingAnalyses.scope, scope)).orderBy(desc(schema.marketingAnalyses.createdAt)).limit(1);
  return r ?? null;
}

/** Items of a view. «all» also shows the items of both brands (same rule items are one decision, see `setItemStatus`). */
export async function listItems(scope: InsightScope, opts: { channel?: string; businesses?: Business[] } = {}): Promise<MarketingInsightItem[]> {
  const I = schema.marketingInsightItems;
  const scopes: InsightScope[] = scope === "all" ? ["all", "polar", "homestory"] : [scope];
  const rows = await db().select().from(I).where(and(inArray(I.scope, scopes))).orderBy(desc(I.updatedAt));
  const seen = new Set<string>();
  const out: MarketingInsightItem[] = [];
  for (const r of rows) {
    if (opts.businesses && r.business && !opts.businesses.includes(r.business)) continue;
    if (opts.channel && r.channel !== opts.channel && r.channel !== "all") continue;
    // visible: decided ones always; open ones only from the latest run
    if (r.status === "new" && !r.current) continue;
    const key = `${r.business ?? ""}:${r.fingerprint}`;
    if (r.fingerprint.startsWith("rule:") && seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => rank[a.priority] - rank[b.priority]);
}

export const STATUSES: InsightStatus[] = ["new", "testing", "confirmed", "rejected"];

export async function setItemStatus(s: Session, id: string, status: InsightStatus, note = ""): Promise<MarketingInsightItem> {
  if (!STATUSES.includes(status)) throw new HttpError(400, "Неизвестный статус.");
  const I = schema.marketingInsightItems;
  const [it] = await db().select().from(I).where(eq(I.id, id));
  if (!it) throw new HttpError(404, "Не найдено.");
  if (!can(s, "ads.propose", { business: it.business ?? undefined }) || (!it.business && !can(s, "marketing.view_all"))) throw new HttpError(403, "Решение принимает владелец или менеджер этого бизнеса.");
  return withTx(async (tx) => {
    let labItemId = it.labItemId;
    if (status === "testing" && !labItemId) {
      const { createIdea } = await import("@/lib/lab");
      const b = it.body as Record<string, unknown>;
      const text = it.kind === "hypothesis"
        ? [`Гипотеза: ${b.hypothesis}`, `Почему: ${b.why}`, `Как проверить: ${b.howToTest}`, `Метрика: ${b.metric}. Ожидание: ${b.expectedEffect}. Срок: ${b.durationDays} дн., бюджет теста: ${b.budgetEur} €.`].join("\n")
        : [`Почему: ${b.why}`, `Что сделать: ${b.what}`].join("\n");
      const lab = await createIdea(tx, { title: it.title, body: text, business: it.business, sourceKind: "data", sourceRef: `insight:${it.id}` }, userActor(s.userId));
      labItemId = lab.id;
    }
    const set = { status, note: note.slice(0, 500), labItemId, decidedBy: s.userId, decidedAt: status === "new" ? null : new Date(), updatedAt: new Date() };
    // the same rule item in «all» and in its brand is ONE decision
    const where = it.fingerprint.startsWith("rule:") ? and(eq(I.fingerprint, it.fingerprint), it.business ? eq(I.business, it.business) : isNull(I.business)) : eq(I.id, id);
    await tx.update(I).set(set).where(where);
    const [after] = await tx.select().from(I).where(eq(I.id, id));
    return after;
  });
}
