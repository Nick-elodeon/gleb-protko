/** The old `hypotheses` table moves into lab_items without loss: same ids, statuses mapped, old fields kept, posts still linked. */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetLabDb } from "./lab-setup";

useTestEnv();
let dbm: typeof import("@/lib/db");
let lab: typeof import("@/lib/lab");
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => { dbm = await import("@/lib/db"); await resetLabDb(); lab = await import("@/lib/lab"); });
beforeEach(async () => { await resetLabDb(); await D().execute(sql`truncate hypotheses, posts, users restart identity cascade`); });

const H = (over: Record<string, unknown>) => ({ title: "Видео", ifThen: "если снять видео, то придут новички", metric: "первые визиты", target: "6 в неделю", budget: "200 €", owner: "Мария", status: "idea" as const, result: "", decision: "", ...over });

describe("migrateHypotheses", () => {
  it("maps statuses, keeps ids and old fields, writes reports, is idempotent", async () => {
    await D().insert(S().users).values({ email: "m@t.l", name: "Мария", passwordHash: "x", role: "staff", job: "smm" });
    const rows = await D().insert(S().hypotheses).values([
      H({ title: "Идея 1", status: "idea" }), H({ title: "Гипотеза", status: "hypothesis" }),
      H({ title: "Идёт", status: "testing", startsOn: "2026-10-01", endsOn: "2026-10-15" }),
      H({ title: "Итог", status: "result", result: "стало 7 в неделю" }),
      H({ title: "Решено", status: "decided", result: "стало 7", decision: "scale" }),
    ]).returning();
    const c = await lab.migrateHypotheses();
    expect(c.items).toBe(5);
    expect(c.reports).toBe(3);
    const items = await D().select().from(S().labItems);
    const by = (t: string) => items.find((i) => i.title === t)!;
    expect(items.map((i) => i.id).sort()).toEqual(rows.map((r) => r.id).sort());
    expect(by("Идея 1")).toMatchObject({ kind: "idea", step: "new" });
    expect(by("Гипотеза")).toMatchObject({ kind: "experiment", step: "hypothesis" });
    expect(by("Идёт")).toMatchObject({ kind: "experiment", step: "running" });
    expect(by("Итог")).toMatchObject({ kind: "experiment", step: "result" });
    expect(by("Решено")).toMatchObject({ kind: "experiment", step: "decision" });
    expect(by("Идёт").startedAt).toBeTruthy();
    expect(by("Идёт").ownerId).toBeTruthy();
    expect((by("Идея 1").data as { legacy: { metric: string } }).legacy.metric).toBe("первые визиты");
    expect((by("Гипотеза").data as { legacy: { target: string } }).legacy.target).toBe("6 в неделю");
    const again = await lab.migrateHypotheses();
    expect(again).toEqual({ items: 0, reports: 0, bindings: 0 });
    expect(await lab.hasUnmigrated()).toBe(false);
    expect(await D().select().from(S().labItems)).toHaveLength(5);
    expect(await D().select().from(S().hypotheses)).toHaveLength(5); // the old table is not dropped here
  });

  it("a post that pointed at a hypothesis stays linked through lab_bindings", async () => {
    const [h] = await D().insert(S().hypotheses).values(H({ status: "testing" })).returning();
    const [p] = await D().insert(S().posts).values({ business: "polar", format: "reel", hypothesisId: h.id } as never).returning();
    const c = await lab.migrateHypotheses();
    expect(c.bindings).toBe(1);
    const [b] = await D().select().from(S().labBindings).where(eq(S().labBindings.entityId, p.id));
    expect(b.labItemId).toBe(h.id);
  });
});
