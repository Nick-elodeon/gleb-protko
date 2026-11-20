/** П3: «Одобрить безопасные» is a WHITE list (03-spec §4.4): nothing that goes out, costs money or touches ads is batchable. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({
  Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post" },
  enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(),
}));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let fx: typeof import("@/lib/approvals/effects");
const D = () => dbm.db();
const S = () => dbm.schema;
const MIN = 60_000;
let ownerId = "";

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  mut = await import("@/lib/mutate");
  ap = await import("@/lib/approvals");
  auth = await import("@/lib/auth");
  fx = await import("@/lib/approvals/effects");
});
afterAll(async () => { await D().execute(sql`truncate approvals, users, notifications, audit_log, domain_events, settings restart identity cascade`); });
beforeEach(async () => {
  await D().execute(sql`truncate approvals, users, notifications, audit_log, domain_events, settings restart identity cascade`);
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "owner", passwordHash: "x", role: "owner" }).returning();
  ownerId = u.id;
});

const blocker = async (kind: string, over: Record<string, unknown> = {}) => {
  const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: kind as never, entity: null, title: kind, payload: {}, risk: "low", requestedBy: null, dedupeKey: `${kind}:${Math.random()}`, ...over }));
  await D().update(S().approvals).set({ createdAt: new Date(Date.now() - 20 * MIN) }).where(eq(S().approvals.id, a.id));
  const row = (await D().select().from(S().approvals).where(eq(S().approvals.id, a.id)))[0];
  const s = await auth.sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, ownerId)))[0]);
  return ap.batchBlocker(row, s, await ap.getApprovalPolicy(), new Date());
};

describe("batchBlocker: outgoing is excluded", () => {
  it.each([
    "post.publish", "message.send", "outbox.send", "quote.send", "campaign.send", "ads.pause", "ads.resume", "ads.budget", "ads.hypothesis",
    "discount", "refund", "expense", "rule.level_change", "month.close", "data.delete", "data.retention", "content.connect", "lab.launch", "lab.decision",
  ])("%s never goes into the batch, even green, aged and without a check problem", async (kind) => {
    expect(await blocker(kind)).not.toBeNull();
  });
  it("a kind nobody has classified is not batchable by default", async () => {
    expect(await blocker("brand.new")).toMatch(/наружу|списка безопасных/);
  });
  it.each(["content.plan", "content.lesson", "ai.lesson", "lab.hypotheses", "lab.report", "quote.draft", "idea.plan", "task.assign", "task.stuck"])("%s is safe: drafts, plans, tasks", async (kind) => {
    expect(await blocker(kind)).toBeNull();
  });
  it("a safe kind with money, a failed check or too young still waits", async () => {
    expect(await blocker("content.plan", { amountCents: 5000 })).toMatch(/сумма/);
    expect(await blocker("content.plan", { checks: [{ label: "x", ok: false }] })).toMatch(/проверка/);
    expect(await blocker("content.plan", { risk: "medium" })).toMatch(/не зелёное/);
  });
  it("batchApprove skips a post and a message with the reason «наружу», approves the plan", async () => {
    const mk = async (kind: string) => {
      const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: kind as never, entity: null, title: kind, payload: {}, risk: "low", requestedBy: null, dedupeKey: kind }));
      await D().update(S().approvals).set({ createdAt: new Date(Date.now() - 20 * MIN) }).where(eq(S().approvals.id, a.id));
      return a.id;
    };
    const [plan, post, msg] = [await mk("content.plan"), await mk("post.publish"), await mk("message.send")];
    const r = await mut.withTx((tx) => ap.batchApprove(tx, [plan, post, msg], mut.userActor(ownerId)));
    expect(r.approved.map((x) => x.id)).toEqual([plan]);
    expect(Object.fromEntries(r.skipped.map((x) => [x.id, x.reason]))).toMatchObject({ [post]: "наружу: только по одному", [msg]: "наружу: только по одному" });
  });
});

describe("effects table", () => {
  it("whitelisted kinds all have a safe effect; outgoing kinds never do", () => {
    for (const k of fx.BATCH_SAFE_KINDS) expect(fx.isSafeEffect(fx.kindEffect(k))).toBe(true);
    for (const k of ["post.publish", "message.send", "quote.send", "campaign.send", "ads.pause", "expense", "data.delete", "rule.level_change"]) expect(fx.batchSafeKind(k)).toBe(false);
    expect(fx.kindEffect("something.new")).toBe("client_message");
    expect(ap.kindSpec("post.publish").effect).toBe("publish");
  });
});
