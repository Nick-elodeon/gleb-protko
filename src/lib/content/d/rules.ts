/**
 * Autopilot rules of package D (SPEC §6 «Контент»). Both start at level 0 (by hand) and never publish anything:
 *   content.week_plan    — Monday 09:00 Riga: 1 = a task «Собрать неделю» for the owner, 2–3 = the plan is built by the idea
 *                          generator (`content_idea_generator`: 3 candidates a slot, the code picks; without a model — the rotation)
 *                          and the card «Утвердить план» lands in «Решения». Ideas stay «new» until a person approves; after the «Да»
 *                          ideas of the next 72 h become posts at once, the rest by the job `content-idea-drafts`.
 *   content.trends_refresh — every morning: trend cards, search suggestions and viral sources (no AI, safeFetch only).
 * Plus a consumer: a rejected plan card drops the run's unreviewed ideas.
 */
import { and, eq, gte, inArray, lt, notInArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx } from "@/lib/mutate";
import { createTaskOnce } from "@/lib/crm/tasks";
import { defineRule } from "@/lib/engine/registry";
import { defineConsumer, ownerIds } from "@/lib/engine/consumers";
import { SYSTEM } from "@/lib/mutate";
import { mondayOf } from "./pure";
import { executePlanRun, startPlanRun } from "./plan";
import { acceptRunBySystem, dropPlanIdeas } from "./plan-run";
import { refreshTrends } from "./trends";

const hourRiga = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", hourCycle: "h23" }).format(d));
const dayRiga = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
const BUSINESSES: Business[] = ["polar", "homestory"];

defineRule({
  key: "content.week_plan", title: "Собрать контент-план недели", business: null, defaultLevel: 0, maxLevel: 3,
  requires: ["ИИ (без ключа — по ротации и шаг человеку)"],
  // Thursday from 10:00: the NEXT week (posts are written 72 h ahead, the owner sees them the evening before). Monday from 09:00:
  // the current week, only when nobody built it (a missed Thursday). The run-time check below skips a week that already has a plan.
  sweep: async ({ now }) => {
    const today = dayRiga(now);
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
    const monday = mondayOf(today);
    if (dow === 4 && hourRiga(now) >= 10) {
      const next = new Date(`${monday}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 7);
      const m = next.toISOString().slice(0, 10);
      return BUSINESSES.map((b) => ({ key: `${b}:${m}`, data: { business: b, monday: m } }));
    }
    if (today !== monday || hourRiga(now) < 9) return [];
    return BUSINESSES.map((b) => ({ key: `${b}:${today}`, data: { business: b, monday: today } }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const business = hit.data!.business as Business;
    const monday = String(hit.data!.monday);
    // The week already has a plan (made by hand or earlier): do not build a second one.
    const recent = await db().select().from(schema.planRuns).where(and(gte(schema.planRuns.createdAt, new Date(now.getTime() - 5 * 86_400_000)), notInArray(schema.planRuns.status, ["failed", "rejected", "cancelled"])));
    if (recent.some((r) => (r.businesses as string[]).includes(business) && String((r.params as { from?: string }).from ?? "") >= monday)) return { status: "skipped", reason: "plan-exists" };
    // ideas already planned for that week (made by hand): no second plan
    const end = new Date(`${monday}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 7);
    const planned = await db().select({ id: schema.contentIdeas.id }).from(schema.contentIdeas).where(and(eq(schema.contentIdeas.business, business), inArray(schema.contentIdeas.status, ["planned", "in_work", "done"]), gte(schema.contentIdeas.plannedAt, new Date(`${monday}T00:00:00Z`)), lt(schema.contentIdeas.plannedAt, end)));
    if (planned.length >= 3) return { status: "skipped", reason: "week-planned" };
    if (cfg.level <= 0) return { status: "skipped", reason: "manual" };
    if (cfg.level === 1) {
      const owners = await ownerIds();
      if (!owners[0]) return { status: "skipped", reason: "no-owner" };
      await withTx((tx) => createTaskOnce(tx, {
        title: `Собрать контент-план недели: ${business === "polar" ? "Polar" : "HomeStory"}`, assigneeId: owners[0], business, dueAt: new Date(now.getTime() + 8 * 3_600_000),
        refKey: `content:week_plan:${business}:${monday}`, description: "Откройте «Контент → План» и нажмите «Предложить идеи на неделю». Идеи и черновики появятся только после вашего одобрения.", labels: ["content"],
      }, SYSTEM));
      return { status: "succeeded", steps: [{ action: "task", status: "ok" }] };
    }
    // unified plan (idea engine): analysis, three scores and Threads texts like the plan screen (sa-gap A1); publishing stays off
    const run = await startPlanRun(null, { businesses: [business], weeks: 1, from: monday, engine: "generator", ie: true });
    if (run.status === "queued") await executePlanRun(run.id, SYSTEM);
    // level 3: the plan is accepted at once; the owner approves each finished post in the bot the evening before
    const accepted = cfg.level >= 3 ? await acceptRunBySystem(run.id) : 0;
    return { status: "succeeded", entity: { type: "plan_run", id: run.id }, steps: [{ action: "plan", status: "ok", output: { runId: run.id, accepted } }] };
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
    // only while this rejected card is the run's latest one: «Вернуть план» clicked before the consumer ran keeps the restored plan
    if (a?.entityId && a.status === "rejected") await dropPlanIdeas(a.entityId, "rejected", a.id);
  },
});
