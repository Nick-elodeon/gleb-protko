/**
 * `hypotheses` → `lab_items` without loss (SPEC §4.7). Idempotent: a row is copied once (the card keeps the old id, so
 * `posts.hypothesis_id` and any link by id stay valid; running it again, or after the old assistant tool added a row, copies
 * only what is missing).
 *
 *   idea → idea/new · hypothesis → experiment/hypothesis · testing → experiment/running · result → experiment/result ·
 *   decided → experiment/decision
 * Every old field survives in `data.legacy`. A written result becomes a report, a recorded decision becomes a decision report
 * (accepted), and posts that pointed at the hypothesis get a `lab_bindings` row (3C).
 */
import { inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Hypothesis } from "../db/schema";
import { parseMoney } from "../money";
import { METRICS } from "../metrics/registry";
import { parseRigaLocal } from "../time";
import type { ExperimentData, IdeaData } from "./types";

type Counts = { items: number; reports: number; bindings: number };

const STEP: Record<Hypothesis["status"], "new" | "hypothesis" | "running" | "result" | "decision"> = {
  idea: "new", hypothesis: "hypothesis", testing: "running", result: "result", decided: "decision",
};

function metricKeyOf(text: string, business: Hypothesis["business"]): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  const hit = METRICS.find((m) => m.key === t || m.label.toLowerCase() === t);
  return hit && (!business || hit.business === "all" || hit.business === business) ? hit.key : null;
}

function legacyOf(h: Hypothesis) {
  return { id: h.id, status: h.status, ifThen: h.ifThen, metric: h.metric, target: h.target, budget: h.budget, startsOn: h.startsOn, endsOn: h.endsOn, result: h.result, decision: h.decision, owner: h.owner };
}

export async function migrateHypotheses(): Promise<Counts> {
  const have = db().select({ id: schema.labItems.id }).from(schema.labItems);
  const rows = (await db().select().from(schema.hypotheses).where(notInArray(schema.hypotheses.id, have)).orderBy(schema.hypotheses.createdAt, schema.hypotheses.id)) as Hypothesis[];
  if (!rows.length) return { items: 0, reports: 0, bindings: 0 };
  const users = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users);
  const ownerOf = (name: string) => users.find((u) => u.name.trim().toLowerCase() === name.trim().toLowerCase() && name.trim())?.id ?? null;
  const counts: Counts = { items: 0, reports: 0, bindings: 0 };

  for (const h of rows) {
    const idea = h.status === "idea";
    const budget = h.budget ? parseMoney(h.budget.replace(/[^\d.,\- ]/g, "")) : null;
    const startedAt = h.startsOn ? parseRigaLocal(h.startsOn) : null;
    const endsAt = h.endsOn ? parseRigaLocal(h.endsOn) : null;
    const data: IdeaData | Partial<ExperimentData> = idea
      ? { body: h.ifThen, source_kind: "human", legacy: legacyOf(h) } as unknown as IdeaData
      : {
        if: h.ifThen, then: "", because: "", metric_key: metricKeyOf(h.metric, h.business), baseline: null, target: null,
        budget_cents: budget && budget > 0 ? budget : null, channel: "", audience: "", legacy: legacyOf(h),
      };
    await db().transaction(async (tx) => {
      const [row] = await tx.insert(schema.labItems).values({
        id: h.id, kind: idea ? "idea" : "experiment", business: h.business, title: h.title, step: STEP[h.status],
        statusNote: idea ? "" : "перенесено из старой лаборатории", ownerId: ownerOf(h.owner), data: data as Record<string, unknown>,
        startedAt: h.status === "testing" || h.status === "result" || h.status === "decided" ? startedAt ?? h.createdAt : null,
        endsAt: h.status === "idea" || h.status === "hypothesis" ? null : endsAt,
        createdAt: h.createdAt, updatedAt: h.updatedAt,
      }).onConflictDoNothing().returning({ id: schema.labItems.id });
      if (!row) return;
      counts.items++;
      if ((h.status === "result" || h.status === "decided") && h.result.trim()) {
        const r = await tx.insert(schema.labReports).values({
          itemId: h.id, version: 1, kind: "report", verdict: null,
          body: { tested: h.ifThen, got: h.result, trust: "low", caveats: ["Перенесено из старой лаборатории: вердикт тогда не считался."] },
          status: h.status === "decided" ? "accepted" : "draft", createdAt: h.updatedAt,
        }).onConflictDoNothing().returning({ id: schema.labReports.id });
        counts.reports += r.length;
      }
      if (h.status === "decided" && (["scale", "iterate", "kill"] as string[]).includes(h.decision)) {
        const r = await tx.insert(schema.labReports).values({
          itemId: h.id, version: 1, kind: "decision", verdict: null,
          body: { decision: h.decision, keep: [], improve: [], remove: [], next_hypotheses: [], actions: [] }, status: "accepted", createdAt: h.updatedAt,
        }).onConflictDoNothing().returning({ id: schema.labReports.id });
        counts.reports += r.length;
      }
    });
  }

  // posts that pointed at a hypothesis get the new link (3C `lab_bindings`), without overwriting an existing one
  const linked = await db().select({ id: schema.posts.id, labItemId: schema.posts.hypothesisId }).from(schema.posts)
    .where(inArray(schema.posts.hypothesisId, rows.map((r) => r.id)));
  for (const p of linked) {
    const ins = await db().insert(schema.labBindings).values({ entityType: "post", entityId: p.id, labItemId: p.labItemId }).onConflictDoNothing().returning({ id: schema.labBindings.entityId });
    counts.bindings += ins.length;
  }
  return counts;
}

/** Cheap check for the board: true when the old table still holds rows that are not cards yet. */
export async function hasUnmigrated(): Promise<boolean> {
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.hypotheses)
    .where(notInArray(schema.hypotheses.id, db().select({ id: schema.labItems.id }).from(schema.labItems)));
  return (r?.n ?? 0) > 0;
}

