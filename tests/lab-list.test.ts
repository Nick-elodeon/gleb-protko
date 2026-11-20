/** П7 (§10.3): «Что попробовать» — пробы со статусом «Идёт» / «Итог» и суммой в €; решение по пробе (lab.decision) попадает в ленту. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { useTestEnv } from "./setup-db";
import { resetLabDb } from "./lab-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let lab: typeof import("@/lib/lab"); let mut: typeof import("@/lib/mutate"); let auth: typeof import("@/lib/auth");
let T: typeof import("@/lib/lab/trials"); let rules: typeof import("@/lib/lab/rules"); let reg: typeof import("@/lib/engine/registry"); let UI: typeof import("@/components/lab/trials-list");
const D = () => dbm.db(); const S = () => dbm.schema;
let owner: import("@/lib/auth").Session;
const act = () => ({ kind: "user" as const, id: owner.userId });

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetLabDb();
  mut = await import("@/lib/mutate"); auth = await import("@/lib/auth"); lab = await import("@/lib/lab"); T = await import("@/lib/lab/trials");
  rules = await import("@/lib/lab/rules"); reg = await import("@/lib/engine/registry"); UI = await import("@/components/lab/trials-list");
  void rules;
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetLabDb();
  await D().execute(sql`truncate users, tasks, notifications, approvals, settings restart identity cascade`);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  owner = await auth.sessionFromUser(o);
});

const DATA = (budget: number) => ({ if: "запустить рекламу на новичков", then: "первых визитов станет больше", because: "новички боятся первого раза", metric_key: "polar.first_visits", success_rule: { op: "gte", value: 6 }, stop_rule: { op: "lt", value: 5 }, duration_days: 14, budget_cents: budget, channel: "Meta" });
async function mk(title: string, step: string, budget: number, biz: "polar" | "homestory" = "polar") {
  const e = await mut.withTx((t) => lab.createExperiment(t, { title, business: biz, data: DATA(budget) as never }, act()));
  const started = step === "hypothesis" || step === "plan" ? null : new Date(Date.now() - 3 * 86_400_000);
  await D().update(S().labItems).set({ step: step as never, startedAt: started, endsAt: started ? new Date(started.getTime() + 14 * 86_400_000) : null }).where(eq(S().labItems.id, e.id));
  return e.id;
}

describe("the list «Что попробовать»", () => {
  it("running trials are «Идёт» with the day and the budget in €, finished ones are «Итог»; drafts are not listed", async () => {
    await mk("Реклама на новичков", "running", 15_000);
    await mk("Скидка на первый визит", "result", 5_000);
    await mk("Старая проба", "closed", 0);
    await mk("Черновик", "plan", 9_999);
    const t = await T.loadTrials(owner);
    expect(t.rows.map((r) => r.title).sort()).toEqual(["Реклама на новичков", "Скидка на первый визит", "Старая проба"]);
    const run = t.rows.find((r) => r.title === "Реклама на новичков")!;
    expect(run.status).toBe("Идёт"); expect(run.detail).toMatch(/день \d+ из 14/);
    expect(run.budgetLine).toMatch(/150 €/); expect(run.budgetLine).toMatch(/14 дн/); expect(run.budgetLine).toMatch(/по плану пробы/);
    expect(t.rows.find((r) => r.title === "Скидка на первый визит")).toMatchObject({ status: "Итог", detail: "ждёт вашего решения" });
    expect(t.rows.find((r) => r.title === "Старая проба")).toMatchObject({ status: "Итог", detail: "решение принято", budgetLine: expect.stringMatching(/Без бюджета/) });
    expect(t.runningCents).toBe(15_000); expect(t.sumLine).toMatch(/1 проба на 150 €/);
  });
  it("renders for the owner without a board: status words, euros, a link to the card", async () => {
    await mk("Реклама на новичков", "running", 15_000);
    const html = renderToStaticMarkup(createElement(UI.TrialsList, { data: await T.loadTrials(owner) }));
    expect(html).toContain('data-testid="trials-list"'); expect(html).toContain("Идёт"); expect(html).toMatch(/150 €/);
    expect(html).toMatch(/href="\/lab\/E-\d+"/); expect(html).not.toMatch(/Идеи|Знания/);
  });
  it("an empty list says what will appear here", async () => {
    const html = renderToStaticMarkup(createElement(UI.TrialsList, { data: await T.loadTrials(owner) }));
    expect(html).toContain("Проб пока нет");
  });
});

describe("lab.decision goes to the common feed", () => {
  it("a chosen decision with no approval is queued by the sweep rule, with the owner's words", async () => {
    const id = await mk("Реклама на новичков", "decision", 15_000);
    await D().update(S().labItems).set({ verdict: "doesnt" }).where(eq(S().labItems.id, id));
    await D().insert(S().labReports).values({ itemId: id, kind: "decision", version: 1, verdict: "doesnt", body: { decision: "kill", keep: [], improve: [], remove: ["Реклама"], next_hypotheses: [], actions: [] }, status: "draft" });
    const rule = reg.getRule("lab.decision_card")!;
    expect(rule).toBeTruthy();
    const hits = await rule.sweep!({ rule, cfg: {} as never, now: new Date() });
    expect(hits.map((h: { entity?: { id: string } }) => h.entity?.id)).toEqual([id]);
    const out = await rule.runHit!({ now: new Date() } as never, hits[0] as never);
    expect(out.status).toBe("succeeded");
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "lab.decision"));
    expect(a).toMatchObject({ status: "pending", entityId: id });
    expect(a.title).toMatch(/Убрать «Реклама на новичков»\?/);
    expect(a.payload).toMatchObject({ decision: "kill", name: "Реклама на новичков" });
    expect(a.amountCents).toBe(15_000);
    // the second pass refreshes the same approval, no duplicates
    await rule.runHit!({ now: new Date() } as never, hits[0] as never);
    expect((await D().select().from(S().approvals).where(eq(S().approvals.kind, "lab.decision"))).length).toBe(1);
    const t = await T.loadTrials(owner);
    expect(t.rows[0]).toMatchObject({ status: "Итог", decisionHref: "/decisions" });
  });
  it("titles per decision", async () => {
    const f = await import("@/lib/lab/flow");
    expect(f.approvalTitle("lab.decision" as never, "X", "scale")).toBe("Оставить «X» везде?");
    expect(f.approvalTitle("lab.decision" as never, "X", "iterate")).toMatch(/^Доработать «X»/);
    expect(f.approvalTitle("lab.decision" as never, "X", "kill")).toBe("Убрать «X»?");
  });
});
