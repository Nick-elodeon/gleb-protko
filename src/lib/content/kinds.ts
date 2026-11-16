/**
 * Approval kinds of wave 5 «Контент» (package A, SOCIAL-ASSIST-PORT §4.4). No import of the approvals registry here
 * (circular): `approvals/registry.ts` registers these specs. A kind without `run` only emits `approval.decided`;
 * the owning package adds `run` here (append-only, requests-w5.md §4):
 *   content.plan    — D: ideas → planned, drafts created
 *   content.lesson  — C/F: lesson candidate → active
 *   content.connect — E: found account → `social_connections` of a brand
 *   ads.hypothesis  — F: `ads_analyst` observation → lab item (through `lab.hypotheses` rules)
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { KindSpec } from "../approvals/registry";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

export const CONTENT_APPROVAL = {
  plan: "content.plan",
  lesson: "content.lesson",
  connect: "content.connect",
  adsHypothesis: "ads.hypothesis",
} as const;

/** Entity types the kinds are about (requests-w5.md §4). */
export const CONTENT_APPROVAL_ENTITY: Record<string, string> = {
  "content.plan": "plan_run", "content.lesson": "design_lesson", "content.connect": "social_connection", "ads.hypothesis": "ads_analysis_run",
};

async function planVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [r] = await db().select({ status: schema.planRuns.status, result: schema.planRuns.result }).from(schema.planRuns).where(eq(schema.planRuns.id, id));
  return r ? sha([r.status, r.result]) : null;
}
async function lessonVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [r] = await db().select({ s: schema.designLessons.status, rule: schema.designLessons.rule, v: schema.designLessons.packVersion }).from(schema.designLessons).where(eq(schema.designLessons.id, id));
  return r ? sha([r.s, r.rule, r.v]) : null;
}
async function connectionVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [r] = await db().select({ s: schema.socialConnections.status, b: schema.socialConnections.business, x: schema.socialConnections.externalId }).from(schema.socialConnections).where(eq(schema.socialConnections.id, id));
  return r ? sha([r.s, r.b, r.x]) : null;
}
async function analysisVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [r] = await db().select({ s: schema.adsAnalysisRuns.status, res: schema.adsAnalysisRuns.result }).from(schema.adsAnalysisRuns).where(eq(schema.adsAnalysisRuns.id, id));
  return r ? sha([r.s, r.res]) : null;
}

export const CONTENT_KINDS: Record<string, KindSpec> = {
  [CONTENT_APPROVAL.plan]: { label: "Контент-план", primary: "Принять план", group: "Контент", editable: ["ideas"], version: planVersion,
    // D: accepted ideas become the plan (+ drafts on their days). Lazy import: the plan code reaches posts → approvals (cycle).
    run: async (a, ctx) => { await (await import("./d/plan-run")).runPlanApproval(a, ctx); } },
  [CONTENT_APPROVAL.lesson]: {
    label: "Урок дизайна", primary: "Включить урок", group: "Контент", telegramButtons: true, version: lessonVersion,
    // F: уроки рекламы и контент-экспериментов (area ads/caption). Урок дизайна включает пакет C (дописать в эту функцию после вызова).
    run: async (a) => {
      const { activateNonDesignLesson } = await import("./f/lessons");
      if (await activateNonDesignLesson(a)) return;
      // Package C: a design lesson becomes active; a layout preference (titleScale) goes into the brand typography.
      await (await import("./editor/signals")).activateDesignLesson(a);
    },
  },
  [CONTENT_APPROVAL.connect]: {
    label: "Подключение аккаунта", primary: "Подключить", group: "Контент", editable: ["business"], version: connectionVersion,
    // Package E: the decision binds the found account to the brand (the only way besides the owner's own button).
    async run(a, ctx) {
      if (a.entityType !== "social_connection" || !a.entityId) return;
      const p = { ...a.payload, ...(a.editedPayload ?? {}) } as { business?: string };
      const business = p.business === "polar" || p.business === "homestory" ? p.business : a.business;
      if (!business) throw new Error("Не выбран бренд для подключения.");
      const { bindCandidate } = await import("./publish/connections");
      const { userActor } = await import("../mutate");
      await bindCandidate(a.entityId, business, userActor(ctx.actorId), a.id);
    },
  },
  [CONTENT_APPROVAL.adsHypothesis]: {
    label: "Гипотеза по рекламе", primary: "В Лабораторию", group: "Реклама", editable: ["hypotheses"], version: analysisVersion,
    run: async (a, ctx) => { const { runAdsHypothesis } = await import("../ads/analysis"); await runAdsHypothesis(a, ctx); },
  },
};
