/**
 * Исполнитель уровня 4 для `content.plan` (03-spec §7.4): уровень, который ставит карточка «Разрешить ИИ … без вашего Да?»,
 * читает код. Уровень 4 → план принимается сам (без карточки, запись в журнале ИИ); правило «спрашивай меня» или пресет
 * держат карточку; без уровня 4 — как раньше, карточка.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "";

beforeAll(async () => {
  dbm = await import("@/lib/db"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/kinds");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  const { sql } = await import("drizzle-orm");
  await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings, plan_runs, content_ideas restart identity cascade`);
  (await import("@/lib/auth/flags")).clearFeatureFlagCache();
  ownerId = (await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning())[0].id;
});

async function plan() {
  const pl = await import("@/lib/content/d/plan");
  const run = await pl.startPlanRun(null, { businesses: ["homestory"], weeks: 1 });
  return pl.executePlanRun(run.id, { kind: "user", id: ownerId });
}
const planCards = async () => D().select().from(S().approvals).where(eq(S().approvals.kind, "content.plan"));

describe("content.plan на уровне 4", () => {
  it("без уровня 4 — карточка, как раньше", async () => {
    const run = await plan();
    expect(run.status).toBe("done");
    expect(await planCards()).toHaveLength(1);
  });

  it("уровень 4 (после «Да» на карточке уровня): план принят сам, карточки нет, в журнале ИИ «сделано»", async () => {
    await (await import("@/lib/ai/loop/levels")).setFnLevel("content.plan", "homestory", 4, ownerId);
    const run = await plan();
    const [cur] = await D().select().from(S().planRuns).where(eq(S().planRuns.id, run.id));
    expect(cur.status).toBe("accepted");
    expect(await planCards()).toHaveLength(0);
    const ideas = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, run.id));
    expect(ideas.length).toBeGreaterThan(0);
    expect(ideas.every((i) => i.status === "planned" || i.status === "in_work")).toBe(true); // in_work — черновик поста создан
    const [p] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.fn, "content.plan"));
    expect(p).toMatchObject({ status: "done", tier: 4 });
  });

  it("уровень 4, но «Стоп всё» — карточка; предложение ждёт вместе с ней", async () => {
    await (await import("@/lib/ai/loop/levels")).setFnLevel("content.plan", "homestory", 4, ownerId);
    const { sql } = await import("drizzle-orm");
    await D().execute(sql`insert into settings (key, business, value) values ('stop.state', null, '{"active":true}'::jsonb)`);
    const run = await plan();
    const [cur] = await D().select().from(S().planRuns).where(eq(S().planRuns.id, run.id));
    expect(cur.status).toBe("done");
    expect(await planCards()).toHaveLength(1);
  });
});
