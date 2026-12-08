/**
 * «Лента Threads»: generate → approve → regenerate keeps approved posts and plan rows; invalid posts get one repair call;
 * publish refuses while the flag `content.threads_publish` is off. Fixture model client only (no network), private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
// the panel's earlier one-call Threads writer; the SA plan-engine week is tested in tests/sa-threads-week.test.ts
process.env.PLAN_SA_TWO_STEP = "0";
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let tw: typeof import("@/lib/content/d/threads-week");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, businesses: ("polar" | "homestory")[] = ["polar", "homestory"]): Sess =>
  ({ userId, role: "owner", name: "T", job: "owner" as never, businesses, flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess;
const WEEK = "2099-01-05"; // a Monday far in the future: never «past»
const slotsOf = (params: Record<string, any>) => {
  const msg = params.messages[0].content;
  const text = typeof msg === "string" ? msg : (msg as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("");
  const m = /Факты \(JSON, доверенные\):\n([\s\S]*?)(?:\n\nВходящие тексты|$)/.exec(text);
  return JSON.parse(m![1]) as { slots: { slot: string; kind: string }[]; repair?: string };
};
let n = 0;
const reply = (params: Record<string, any>, bad: string[] = []) => {
  const f = slotsOf(params);
  return {
    posts: f.slots.map((s) => ({
      slot: s.slot, kind: s.kind, hook: `Первая строка ${s.slot}`,
      text: bad.includes(s.slot) && !f.repair ? `Смотрите madgrow.lv, вариант ${++n}: что выберете?` : `Что вы выберете для спальни, вариант ${++n}: блэкаут или лён?`,
      topicTag: "шторы", photoBrief: s.kind === "photo" ? "Окно до и после" : null, pollOptions: s.kind === "poll" ? ["Блэкаут", "Лён"] : null, replyIdea: "Расскажем, как считаем замер",
    })),
  };
};
const threadsRows = () => D().select().from(S().contentIdeas).where(sql`${S().contentIdeas.details}->'threads' is not null`);

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  tw = await import("@/lib/content/d/threads-week"); flags = await import("@/lib/auth/flags");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate content_ideas, posts, approvals restart identity cascade`);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = sess(o.id); box.s = owner;
  client.setFixtureClient(null);
  await flags.setFeatureFlag("content.threads_publish", false);
});

describe("«Лента Threads»: неделя", () => {
  it("generates the 5 posts of the default rhythm in Riga time; one repair call fixes a post with a link", async () => {
    const f = fixture((p) => reply(p, ["tue-am"]));
    client.setFixtureClient(f.client);
    const r = await tw.generateThreadsWeek(owner, { business: "homestory", weekStart: WEEK, language: "ru" });
    expect(r.saved).toBe(5);
    expect(r.rejected).toEqual([]);
    expect(f.calls).toHaveLength(2); // week + repair of one slot
    const rows = await threadsRows();
    expect(rows).toHaveLength(5);
    const mon = rows.find((x) => (x.details as any).threads.slot === "mon-am")!;
    expect(mon.plannedAt!.toISOString()).toBe("2099-01-05T07:00:00.000Z"); // 09:00 Riga, UTC+2
    expect(mon.source).toBe("threads");
    expect((mon.details as any).threads).toMatchObject({ weekStart: WEEK, slot: "mon-am", kind: "question", status: "draft", topicTag: "шторы" });
    const tue = rows.find((x) => (x.details as any).threads.slot === "tue-am")!;
    expect((tue.details as any).threads.text).not.toMatch(/madgrow/);
  });

  it("a post that stays invalid after the repair is dropped, the rest is saved", async () => {
    const f = fixture((p) => { const r = reply(p); if (slotsOf(p).slots.some((s) => s.slot === "fri-pm")) r.posts = r.posts.map((x) => (x.slot === "fri-pm" ? { ...x, text: "Пишите на www.example.com всем?" } : x)); return r; });
    client.setFixtureClient(f.client);
    const r = await tw.generateThreadsWeek(owner, { business: "polar", weekStart: WEEK, language: "ru" });
    expect(r.saved).toBe(4);
    expect(r.rejected.map((x) => x.slot)).toEqual(["fri-pm"]);
  });

  it("regenerate keeps approved posts and plan rows, replaces only drafts", async () => {
    client.setFixtureClient(fixture((p) => reply(p)).client);
    await tw.generateThreadsWeek(owner, { business: "homestory", weekStart: WEEK, language: "ru" });
    const view = await tw.listThreadsWeek(owner, "homestory", WEEK);
    const wed = view.posts.find((p) => p.slot === "wed-am")!;
    await tw.approveThreadsPost(owner, wed.id, true);
    // a row from the unified plan (shape: details.threads with planKey and origin 'plan') in the slot of thu-noon (12:00 Riga)
    const [planRow] = await D().insert(S().contentIdeas).values({
      title: "Из плана", format: "post", pillar: "experience", business: "homestory", status: "planned", source: "threads", plannedAt: new Date("2099-01-08T10:00:00Z"),
      details: { threads: { weekStart: WEEK, planKey: `${WEEK}:plan-1`, origin: "plan", kind: "story", hook: "h", text: "История из плана: что скажете об этом?", topicTag: "шторы", status: "draft" } },
    }).returning();
    const draftIds = view.posts.filter((p) => p.id !== wed.id).map((p) => p.id);

    const f = fixture((p) => reply(p));
    client.setFixtureClient(f.client);
    const r = await tw.generateThreadsWeek(owner, { business: "homestory", weekStart: WEEK, language: "ru" });
    expect(r.keptApproved).toBe(1);
    expect(r.keptPlan).toBe(1);
    expect(f.calls[0] && slotsOf(f.calls[0].params).slots.map((s) => s.slot)).not.toContain("wed-am"); // approved slot is not rewritten
    expect(slotsOf(f.calls[0].params).slots.map((s) => s.slot)).not.toContain("thu-noon"); // plan row owns its slot
    const after = await threadsRows();
    expect(after.find((x) => x.id === wed.id)).toBeTruthy();
    expect(after.find((x) => x.id === planRow.id)).toBeTruthy();
    expect((after.find((x) => x.id === planRow.id)!.details as any).threads.text).toBe("История из плана: что скажете об этом?");
    for (const id of draftIds) expect(after.find((x) => x.id === id)).toBeUndefined(); // old drafts are gone
    expect(after.filter((x) => (x.details as any).threads.origin === "feed" || !(x.details as any).threads.origin)).toHaveLength(3 + 1); // 5 slots − approved − plan row = 3 new drafts, + the approved one
    const view2 = await tw.listThreadsWeek(owner, "homestory", WEEK);
    expect(view2.posts.find((p) => p.id === planRow.id)?.fromPlan).toBe(true);
    expect(view2.posts.find((p) => p.id === wed.id)?.status).toBe("approved");
  });

  it("P2-12: regenerate never replaces a draft the person edited by hand (it keeps its slot)", async () => {
    client.setFixtureClient(fixture((p) => reply(p)).client);
    await tw.generateThreadsWeek(owner, { business: "polar", weekStart: WEEK, language: "ru" });
    const view = await tw.listThreadsWeek(owner, "polar", WEEK);
    const mine = view.posts.find((p) => p.status === "draft")!;
    await tw.editThreadsPost(owner, mine.id, { text: "Мой собственный текст: что думаете?" });
    const f = fixture((p) => reply(p));
    client.setFixtureClient(f.client);
    const r = await tw.generateThreadsWeek(owner, { business: "polar", weekStart: WEEK, language: "ru" });
    expect(r.keptEdited).toBe(1);
    expect(r.keptApproved).toBe(0);
    expect(slotsOf(f.calls[0].params).slots.map((s) => s.slot)).not.toContain(mine.slot);
    const after = await tw.listThreadsWeek(owner, "polar", WEEK);
    expect(after.posts.find((p) => p.id === mine.id)?.text).toBe("Мой собственный текст: что думаете?");
  });

  it("edit shows live problems, approve refuses a post with problems, editing an approved post sends it back to draft", async () => {
    client.setFixtureClient(fixture((p) => reply(p)).client);
    await tw.generateThreadsWeek(owner, { business: "polar", weekStart: WEEK, language: "ru" });
    const post = (await tw.listThreadsWeek(owner, "polar", WEEK)).posts.find((p) => p.slot === "mon-am")!;
    const bad = await tw.editThreadsPost(owner, post.id, { text: "Ставьте лайк и пишите + в комментариях?" });
    expect(bad.problems.map((x) => x.code)).toContain("ENGAGEMENT_BAIT");
    await expect(tw.approveThreadsPost(owner, post.id, true)).rejects.toThrow();
    await tw.editThreadsPost(owner, post.id, { text: "Какая парная вам ближе: сухая или с паром?" });
    expect((await tw.approveThreadsPost(owner, post.id, true)).status).toBe("approved");
    expect((await tw.editThreadsPost(owner, post.id, { text: "Как вам утро у воды: до рассвета или после?" })).status).toBe("draft");
    await tw.removeThreadsPost(owner, post.id);
    expect((await threadsRows()).find((x) => x.id === post.id)).toBeUndefined();
  });

  it("does not leak the Threads feed rows into the content plan grid", async () => {
    client.setFixtureClient(fixture((p) => reply(p)).client);
    await tw.generateThreadsWeek(owner, { business: "homestory", weekStart: WEEK, language: "ru" });
    const { listIdeas } = await import("@/lib/content/d/ideas");
    expect(await listIdeas(owner, {})).toHaveLength(0);
  });

  it("a person of the other business cannot generate (no model call)", async () => {
    const f = fixture((p) => reply(p));
    client.setFixtureClient(f.client);
    await expect(tw.generateThreadsWeek(sess(owner.userId, ["homestory"]), { business: "polar", weekStart: WEEK, language: "ru" })).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
});

describe("«Опубликовать» выключено по умолчанию", () => {
  async function approvedPost() {
    client.setFixtureClient(fixture((p) => reply(p)).client);
    await tw.generateThreadsWeek(owner, { business: "homestory", weekStart: WEEK, language: "ru" });
    const post = (await tw.listThreadsWeek(owner, "homestory", WEEK)).posts.find((p) => p.slot === "mon-am")!;
    await tw.approveThreadsPost(owner, post.id, true);
    return post;
  }

  it("service and route refuse while the flag is off, nothing is created", async () => {
    const post = await approvedPost();
    await expect(tw.publishThreadsPost(owner, post.id)).rejects.toThrow(/выключен/);
    const route = await import("@/app/api/content/threads/route");
    const res = await route.POST(new Request("http://t/api/content/threads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "publish", id: post.id }) }));
    expect(res.status).toBe(403);
    expect(await D().select().from(S().posts)).toHaveLength(0);
  });

  it("with the flag on: creates a normal post + approval, respects the daily cap and the gap", async () => {
    const post = await approvedPost();
    await flags.setFeatureFlag("content.threads_publish", true);
    const r = await tw.publishThreadsPost(owner, post.id);
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, r.postId));
    expect(p).toMatchObject({ business: "homestory", format: "post", origin: "threads", status: "ready" });
    expect(p.caption).toMatch(/спальни/);
    expect(p.hashtags).toEqual(["шторы"]);
    expect((await D().select().from(S().approvals).where(and(eq(S().approvals.kind, "post.publish"), eq(S().approvals.entityId, r.postId)))).length).toBe(1);
    await expect(tw.publishThreadsPost(owner, post.id)).rejects.toThrow(/уже отправлен/);
    // a photo post (thu-noon in the 5-slot rhythm) is not sent as text
    const noon = (await tw.listThreadsWeek(owner, "homestory", WEEK)).posts.find((x) => x.slot === "thu-noon")!;
    await tw.approveThreadsPost(owner, noon.id, true);
    await expect(tw.publishThreadsPost(owner, noon.id)).rejects.toThrow(/фото/);
  });
});
