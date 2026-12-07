/** The calendar read model (readCalendar) and «Отметить использованной» (setIdeaUsed) against a private test DB. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel", publishPost: "publish-post", renderPost: "render-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let dbm: typeof import("@/lib/db");
beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetAiDb(); });

async function sess() {
  const owner = (await dbm.db().insert(dbm.schema.users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning())[0]!;
  return { userId: owner.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
}

describe("calendar read model", () => {
  it("returns a plan idea and a scheduled post of the range, flags what the panel adds, and nothing outside the range", async () => {
    const s = await sess();
    const { readCalendar } = await import("@/lib/content/d/calendar-read");
    const I = dbm.schema.contentIdeas, P = dbm.schema.posts;
    const day = (d: number) => new Date(Date.UTC(2026, 11, d, 9, 0));
    await dbm.db().insert(I).values({ business: "polar", title: "Sauna rules", format: "carousel", pillar: "education", hook: "h", cta: "c", status: "planned", source: "manual", plannedAt: day(10) } as never);
    await dbm.db().insert(I).values({ business: "polar", title: "Far away", format: "carousel", pillar: "education", hook: "h", cta: "c", status: "planned", source: "manual", plannedAt: day(28) } as never);
    await dbm.db().insert(P).values({ business: "polar", format: "carousel", status: "draft", caption: "A draft post", brief: "b", scheduledAt: day(9) } as never);
    const r = await readCalendar(s, ["polar", "homestory"], { from: new Date(Date.UTC(2026, 11, 7)), to: new Date(Date.UTC(2026, 11, 14)) }, new Date(Date.UTC(2026, 11, 7, 12)));
    const keys = r.entries.map((e) => e.key.split(":")[0]).sort();
    expect(r.entries.length).toBe(2);
    expect(keys).toEqual(["content", "idea"]);
    expect(r.brands.map((b) => b.slug).sort()).toEqual(["homestory", "polar"]);
    expect(r.entries.every((e) => e.brand === "polar")).toBe(true);
  });
  it("a person sees only the businesses of their scope", async () => {
    const s = await sess();
    const { readCalendar } = await import("@/lib/content/d/calendar-read");
    const r = await readCalendar(s, [], { from: new Date(Date.UTC(2026, 11, 7)), to: new Date(Date.UTC(2026, 11, 14)) });
    expect(r.entries).toEqual([]);
  });
});

describe("«Отметить использованной»", () => {
  it("sets and clears only the used mark: status and date stay", async () => {
    const s = await sess();
    const { setIdeaUsed, ideaView } = await import("@/lib/content/d/ideas");
    const I = dbm.schema.contentIdeas;
    const [row] = await dbm.db().insert(I).values({ business: "polar", title: "Idea", format: "carousel", pillar: "education", hook: "h", cta: "c", status: "planned", source: "manual", plannedAt: new Date(Date.UTC(2026, 11, 10, 9, 0)) } as never).returning();
    expect(ideaView(row!).used).toBe(false);
    const on = await setIdeaUsed(s, row!.id, true);
    expect(ideaView(on).used).toBe(true);
    expect(on.status).toBe("planned");
    expect(on.plannedAt?.toISOString()).toBe(row!.plannedAt?.toISOString());
    expect(ideaView(await setIdeaUsed(s, row!.id, false)).used).toBe(false);
  });
});

const ago = (min: number) => new Date(Date.now() + min * 60_000);

describe("moving a live post (reschedulePost)", () => {
  async function live(over: Record<string, unknown> = {}, dstatus = "queued") {
    const P = dbm.schema.posts, D = dbm.schema.publicationDeliveries;
    const [post] = await dbm.db().insert(P).values({ business: "polar", format: "story", status: "scheduled", caption: "c", brief: "b", scheduledAt: ago(120), ...over } as never).returning();
    const [del] = await dbm.db().insert(D).values({ business: "polar", postId: post!.id, channel: "manual:instagram", format: "story", status: dstatus, scheduledAt: ago(120), requestKey: `rk-${Math.random()}` } as never).returning();
    return { post: post!, del: del! };
  }
  it("changes only the time: same post, channel, format and approval; deliveries follow", async () => {
    const { reschedulePost } = await import("@/lib/posts");
    const { post, del } = await live();
    const at = ago(300);
    await reschedulePost(post.id, at, "tester");
    const [p] = await dbm.db().select().from(dbm.schema.posts).where((await import("drizzle-orm")).eq(dbm.schema.posts.id, post.id));
    const [d] = await dbm.db().select().from(dbm.schema.publicationDeliveries).where((await import("drizzle-orm")).eq(dbm.schema.publicationDeliveries.id, del.id));
    expect(p!.status).toBe("scheduled");
    expect(p!.scheduledAt!.getTime()).toBe(at.getTime());
    expect(d!.scheduledAt!.getTime()).toBe(at.getTime());
    expect([d!.channel, d!.format, d!.status]).toEqual(["manual:instagram", "story", "queued"]);
  });
  it("refuses a moment under 10 minutes ahead, and leaves the post exactly as it was", async () => {
    const { reschedulePost } = await import("@/lib/posts");
    const { eq } = await import("drizzle-orm");
    const { post } = await live();
    for (const min of [-5, 0.5, 1, 9]) await expect(reschedulePost(post.id, ago(min), "t")).rejects.toThrow();
    const [p] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, post.id));
    expect(p!.scheduledAt!.getTime()).toBe(post.scheduledAt!.getTime());
    expect(p!.status).toBe("scheduled");
  });
  it("refuses a post whose publication has started or is not live; nothing changes", async () => {
    const { reschedulePost } = await import("@/lib/posts");
    const { eq } = await import("drizzle-orm");
    const started = await live({}, "submitting");
    await expect(reschedulePost(started.post.id, ago(300), "t")).rejects.toThrow();
    const draft = await live({ status: "draft" });
    await expect(reschedulePost(draft.post.id, ago(300), "t")).rejects.toThrow();
    const [d] = await dbm.db().select().from(dbm.schema.publicationDeliveries).where(eq(dbm.schema.publicationDeliveries.id, started.del.id));
    expect(d!.scheduledAt!.getTime()).toBe(started.del.scheduledAt!.getTime());
  });
});

describe("reschedulePost: rollback when the new job cannot be queued", () => {
  async function live() {
    const [post] = await dbm.db().insert(dbm.schema.posts).values({ business: "polar", format: "story", status: "scheduled", caption: "c", brief: "b", scheduledAt: ago(120) } as never).returning();
    await dbm.db().insert(dbm.schema.publicationDeliveries).values({ business: "polar", postId: post!.id, channel: "manual:instagram", format: "story", status: "queued", scheduledAt: ago(120), requestKey: `rk-${Math.random()}` } as never);
    return post!;
  }
  it("puts the old time back when nothing else changed", async () => {
    const { reschedulePost } = await import("@/lib/posts");
    const { eq } = await import("drizzle-orm");
    const q = await import("@/lib/queue");
    const post = await live();
    vi.mocked(q.enqueue).mockRejectedValueOnce(new Error("queue down"));
    await expect(reschedulePost(post.id, ago(300), "t")).rejects.toThrow("queue down");
    const [p] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, post.id));
    expect(p!.scheduledAt!.getTime()).toBe(post.scheduledAt!.getTime());
    expect(p!.status).toBe("scheduled");
  });
  it("does not touch a post that someone changed meanwhile (no re-enqueue of the old job)", async () => {
    const { reschedulePost } = await import("@/lib/posts");
    const { eq } = await import("drizzle-orm");
    const q = await import("@/lib/queue");
    const post = await live();
    const at = ago(300);
    vi.mocked(q.enqueue).mockClear();
    vi.mocked(q.enqueue).mockImplementationOnce(async () => { await dbm.db().update(dbm.schema.posts).set({ status: "published" } as never).where(eq(dbm.schema.posts.id, post.id)); throw new Error("queue down"); });
    await expect(reschedulePost(post.id, at, "t")).rejects.toThrow("queue down");
    const [p] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, post.id));
    expect(p!.status).toBe("published");
    expect(p!.scheduledAt!.getTime()).toBe(at.getTime());
    expect(vi.mocked(q.enqueue)).toHaveBeenCalledTimes(1);
  });
});

describe("a manual «использована» mark and the hour of a quick-added idea", () => {
  it("the mark survives a status change (new -> planned by a move)", async () => {
    const s = await sess();
    const { setIdeaUsed, moveIdea, ideaView } = await import("@/lib/content/d/ideas");
    const I = dbm.schema.contentIdeas;
    const [row] = await dbm.db().insert(I).values({ business: "polar", title: "Idea", format: "carousel", pillar: "education", hook: "h", cta: "c", status: "new", source: "manual" } as never).returning();
    await setIdeaUsed(s, row!.id, true);
    const moved = await moveIdea(s, row!.id, "2099-01-02", "10:00");
    expect(moved.status).toBe("planned");
    expect(ideaView(moved).used).toBe(true);
    const back = await moveIdea(s, row!.id, null);
    expect(back.status).toBe("new");
    expect(ideaView(back).used).toBe(true);
    expect(ideaView(await setIdeaUsed(s, row!.id, false)).used).toBe(false);
    expect(ideaView(await moveIdea(s, row!.id, "2099-01-03")).used).toBe(false);
  });
  it("an idea created with timeSet reads back as timed (the hour is kept)", async () => {
    const s = await sess();
    const { createIdea } = await import("@/lib/content/d/ideas");
    const { readCalendar } = await import("@/lib/content/d/calendar-read");
    await createIdea(s, { title: "On the hour", business: "polar", format: "post", date: "2026-12-10", time: "15:00", details: { timeSet: true } } as never);
    await createIdea(s, { title: "On the day", business: "polar", format: "post", date: "2026-12-10", time: "12:00" } as never);
    const r = await readCalendar(s, ["polar"], { from: new Date(Date.UTC(2026, 11, 9)), to: new Date(Date.UTC(2026, 11, 12)) }, new Date(Date.UTC(2026, 11, 7)));
    const by = (t: string) => r.entries.find((e) => e.title === t)!;
    expect(by("On the hour").timed).toBe(true);
    expect(by("On the day").timed).toBe(false);
  });
});

describe("plan run: audience notes and the number of ideas", () => {
  it("are stored in the run params", async () => {
    const s = await sess();
    const { startPlanRun, executePlanRun } = await import("@/lib/content/d/plan");
    const { eq } = await import("drizzle-orm");
    const run = await startPlanRun(s, { businesses: ["polar"], weeks: 1, ie: true, ideaCount: 3, audienceNotes: "  riga families  " });
    expect(run.params).toMatchObject({ ideaCount: 3, audienceNotes: "riga families" });
    await executePlanRun(run.id, { kind: "user", id: (s as { userId: string }).userId } as never);
    const ideas = await dbm.db().select().from(dbm.schema.contentIdeas).where(eq(dbm.schema.contentIdeas.planRunId, run.id));
    expect(ideas.length).toBeLessThanOrEqual(3);
  });
});
