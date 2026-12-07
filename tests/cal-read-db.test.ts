/** The calendar read model (readCalendar) and «Отметить использованной» (setIdeaUsed) against a private test DB. */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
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
