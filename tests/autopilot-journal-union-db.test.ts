import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();

describe("journalUnion на базе", () => {
  let dbm: typeof import("@/lib/db");
  beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); });
  afterAll(async () => { await dbm.closeDb(); });
  it("читает четыре источника, ИИ-вызов под решением не дублируется", async () => {
    const { schema } = dbm; const d = dbm.db();
    const [ai1] = await d.insert(schema.aiRuns).values({ agentKey: "owner_brief", mode: "ai", status: "succeeded" }).returning();
    await d.insert(schema.aiRuns).values({ agentKey: "other", mode: "ai", status: "failed", error: "x" });
    await d.insert(schema.approvals).values({ kind: "post.publish", title: "Пост", status: "rejected", rejectReason: "Не сейчас", decidedAt: new Date(), aiRunId: ai1.id });
    await d.insert(schema.approvals).values({ kind: "post.publish", title: "Ждёт", status: "pending" });
    const { journalUnion } = await import("@/lib/autopilot/journal-union");
    const rows = await journalUnion();
    expect(rows.map((r) => r.origin).sort()).toEqual(["ai_run", "approval"]);
    expect(rows.find((r) => r.origin === "approval")!.exec!.state).toBe("rejected");
  });
});
