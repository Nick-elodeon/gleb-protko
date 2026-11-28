/**
 * Autopilot rules of package D (SPEC §6 «Контент»). Both start at level 0 (by hand) and never publish anything:
 *   content.week_plan    — Monday 09:00 Riga: 1 = a task «Собрать неделю» for the owner, 2–3 = the plan is built by the idea
 *                          generator (`content_idea_generator`: 3 candidates a slot, the code picks; without a model — the rotation)
 *                          and the card «Утвердить план» lands in «Решения». Ideas stay «new» until a person approves; after the «Да»
 *                          ideas of the next 72 h become posts at once, the rest by the job `content-idea-drafts`.
 *   content.trends_refresh — every morning: trend cards, search suggestions and viral sources (no AI, safeFetch only).
 * Plus a consumer: a rejected plan card drops the run's unreviewed ideas.
 */
import { and, eq, gte, notInArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx } from "@/lib/mutate";
import { createTaskOnce } from "@/lib/crm/tasks";
import { defineRule } from "@/lib/engine/registry";
import { defineConsumer, ownerIds } from "@/lib/engine/consumers";
import { SYSTEM } from "@/lib/mutate";
import { mondayOf } from "./pure";
import { executePlanRun, startPlanRun } from "./plan";
import { dropPlanIdeas } from "./plan-run";
import { refreshTrends } from "./trends";

const hourRiga = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", hourCycle: "h23" }).format(d));
const dayRiga = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
const BUSINESSES: Business[] = ["polar", "homestory"];

defineRule({
  key: "content.week_plan", title: "Собрать контент-план недели", business: null, defaultLevel: 0, maxLevel: 3,
  requires: ["ИИ (без ключа — по ротации и шаг человеку)"],
  sweep: async ({ now }) => {
    if (hourRiga(now) < 9) return [];
    const today = dayRiga(now);
    if (today !== mondayOf(today)) return [];
    return BUSINESSES.map((b) => ({ key: `${b}:${today}`, data: { business: b, monday: today } }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const business = hit.data!.business as Business;
    const monday = String(hit.data!.monday);
    // The week already has a plan (made by hand or earlier): do not build a second one.
    const recent = await db().select().from(schema.planRuns).where(and(gte(schema.planRuns.createdAt, new Date(now.getTime() - 5 * 86_400_000)), notInArray(schema.planRuns.status, ["failed", "rejected", "cancelled"])));
    if (recent.some((r) => (r.businesses as string[]).includes(business) && String((r.params as { from?: string }).from ?? "") >= monday)) return { status: "skipped", reason: "plan-exists" };
    if (cfg.level <= 0) return { status: "skipped", reason: "manual" };
    if (cfg.level === 1) {
      const owners = await ownerIds();
      if (!owners[0]) return { status: "skipped", reason: "no-owner" };
      await withTx((tx) => createTaskOnce(tx, {
        title: `Собрать контент-план недели: ${business === "polar" ? "Polar" : "HomeStory"}`, assigneeId: owners[0], business, dueAt: new Date(now.getTime() + 8 * 3_600_000),
        refKey: `content:week_plan:${business}:${monday}`, description: "Откройте «Контент → План» и нажмите «Собрать неделю». Идеи и черновики появятся только после вашего утверждения.", labels: ["content"],
      }, SYSTEM));
      return { status: "succeeded", steps: [{ action: "task", status: "ok" }] };
    }
    const run = await startPlanRun(null, { businesses: [business], weeks: 1, from: monday, engine: "generator" });
    if (run.status === "queued") await executePlanRun(run.id, SYSTEM);
    return { status: "succeeded", entity: { type: "plan_run", id: run.id }, steps: [{ action: "plan", status: "ok", output: { runId: run.id } }] };
  },
});

defineRule({
  key: "content.trends_refresh", title: "Обновить тренды и сезонные поводы", business: null, defaultLevel: 0, maxLevel: 3,
  sweep: async ({ now }) => (hourRiga(now) < 5 ? [] : [{ key: `trends:${dayRiga(now)}` }]),
  runHit: async ({ cfg, now }) => {
    if (cfg.level <= 0) return { status: "skipped", reason: "manual" };
    const r = await refreshTrends({ now });
    return { status: "succeeded", steps: [{ action: "refresh", status: "ok", output: r }] };
  },
});

defineConsumer({
  key: "content.plan_rejected", on: ["approval.decided"],
  run: async (ev) => {
    const p = ev.payload as { kind?: string; decision?: string };
    if (p.kind !== "content.plan" || p.decision !== "reject" || !ev.entityId) return;
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, ev.entityId));
    if (a?.entityId) await dropPlanIdeas(a.entityId, "rejected");
  },
});
