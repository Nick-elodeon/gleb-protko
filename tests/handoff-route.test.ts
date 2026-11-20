/** П9: POST /api/tasks/handoff: из ленты и из рекламы; нет исполнителя — 409 с понятным текстом; чужому менеджеру нельзя. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

const GLEB = "00000000-0000-4000-8000-0000000000a1";
const NIKOLAI = "00000000-0000-4000-8000-0000000000a2";
let dbm: typeof import("@/lib/db"), E: typeof import("@/lib/crm/executor"), AP: typeof import("@/lib/approvals/service"), M: typeof import("@/lib/mutate");
beforeAll(async () => { dbm = await import("@/lib/db"); E = await import("@/lib/crm/executor"); AP = await import("@/lib/approvals/service"); M = await import("@/lib/mutate"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  await dbm.db().insert(dbm.schema.users).values([
    { id: GLEB, email: "g@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" },
    { id: NIKOLAI, email: "n@t.l", name: "Николай", passwordHash: "x", role: "owner", job: "owner" },
  ]);
  box.s = { userId: GLEB, role: "owner", name: "Глеб" };
});
const post = async (body: unknown) => {
  const { POST } = await import("@/app/api/tasks/handoff/route");
  return POST(new Request("https://polar.example.com/api/tasks/handoff", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
};
const card = (kind: "ads.pause" | "post.publish") => M.withTx((tx) => AP.requestApproval(tx, {
  kind, entity: { type: "x", id: "e1" }, title: kind === "ads.pause" ? "Поставьте на паузу «А»: 90 € за 14 дн., 0 заявок" : "Опубликуйте сами: «Весна»",
  summary: "Сделайте руками.", payload: {}, preview: { manualHref: "https://example.com/where" }, risk: "low", reversible: true, requestedBy: null, business: "polar", notify: false,
} as never));

describe("POST /api/tasks/handoff", () => {
  it("из ленты (пост) и из рекламы (пауза): задача Николаю, ответ с номером задачи", async () => {
    await E.setExecutorUserId(NIKOLAI);
    for (const kind of ["post.publish", "ads.pause"] as const) {
      const ap = await card(kind);
      const r = await post({ approvalId: ap.id });
      expect(r.status).toBe(200);
      const j = await r.json();
      expect(j).toMatchObject({ ok: true, executorName: "Николай", already: false });
      expect(j.message).toMatch(/^Передано: Николай, задача T-\d+$/);
    }
    expect((await dbm.db().select().from(dbm.schema.tasks))).toHaveLength(2);
  });
  it("повтор: «Уже передано», новых задач нет", async () => {
    await E.setExecutorUserId(NIKOLAI);
    const ap = await card("ads.pause");
    await post({ approvalId: ap.id });
    const j = await (await post({ approvalId: ap.id })).json();
    expect(j.already).toBe(true);
    expect(j.message).toMatch(/^Уже передано/);
    expect(await dbm.db().select().from(dbm.schema.tasks)).toHaveLength(1);
  });
  it("исполнителя нет: 409 и текст, куда идти; без решения и заголовка — 400", async () => {
    const ap = await card("ads.pause");
    const r = await post({ approvalId: ap.id });
    expect(r.status).toBe(409);
    expect((await r.json()).error ?? "").toMatch(/Исполнитель не назначен/);
    const bad = await post({});
    expect(bad.status).toBe(400);
  });
});
