/** Round 3: readCalendar and «Идеи недели» (GET /api/content/plan → listIdeas) read the same ideas of a week, at the same times; free slots after them. */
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
const riga = (day: number, hhmm: string) => new Date(`2026-12-${String(day).padStart(2, "0")}T${hhmm}:00+02:00`);

describe("calendar = «Идеи недели» (DB)", () => {
  it("ideas with a Threads text made from them stay on the calendar; feed drafts are on neither screen", async () => {
    const s = await sess();
    const { readCalendar } = await import("@/lib/content/d/calendar-read");
    const { listIdeas, ideaView } = await import("@/lib/content/d/ideas");
    const I = dbm.schema.contentIdeas;
    const base = { business: "polar", pillar: "education", hook: "h", cta: "", status: "new", source: "plan" } as const;
    // round 8: an ACCEPTED plan (a plan still waiting keeps its proposals out of the calendar — r8-plan-proposals-db)
    const [run] = await dbm.db().insert(dbm.schema.planRuns).values({ businesses: ["polar"], status: "accepted", params: {} } as never).returning();
    const rows = [
      ["Сторис пн", "story", riga(14, "12:30")], ["Сторис ср", "story", riga(16, "09:00")], ["Сторис пт", "story", riga(18, "12:30")],
      ["Reels сб", "reel", riga(19, "11:00")], ["Фото вс", "post", riga(20, "11:00")], ["Карусель вт", "carousel", riga(15, "18:00")],
    ] as const;
    const ideas = [];
    for (const [title, format, plannedAt] of rows) ideas.push((await dbm.db().insert(I).values({ ...base, title, format, plannedAt, planRunId: run!.id } as never).returning())[0]!);
    for (const [n, it] of ideas.slice(0, 5).entries()) {
      await dbm.db().insert(I).values({ ...base, source: "threads", format: "post", title: `Threads ${n}`, plannedAt: riga(14 + n, "20:00"), planRunId: run!.id, details: { threads: { origin: "plan", weekStart: "2026-12-14", text: "t", ideaId: it.id } } } as never);
    }
    await dbm.db().insert(I).values({ ...base, source: "threads", format: "post", title: "Лента вт", plannedAt: riga(15, "09:00"), details: { threads: { weekStart: "2026-12-14", text: "t" } } } as never);
    await dbm.db().insert(I).values({ ...base, source: "threads", format: "post", title: "Лента чт", plannedAt: riga(17, "12:00"), details: { threads: { weekStart: "2026-12-14", text: "t" } } } as never);

    const range = { from: riga(14, "00:00"), to: riga(21, "00:00") };
    const cal = await readCalendar(s, ["polar", "homestory"], range, riga(13, "12:00"));
    const board = (await listIdeas(s, { from: range.from, to: range.to })).filter((i) => i.status !== "dropped").map(ideaView);
    expect(board.length).toBe(11);
    expect(cal.entries.length).toBe(board.length);
    expect(cal.entries.map((e) => e.ideaId).sort()).toEqual(board.map((i) => i.id).sort());
    expect(cal.entries.some((e) => e.title.startsWith("Лента"))).toBe(false);
    // the Saturday Reels idea takes the 11:00 slot of the brand (whatever slots the brand has)
    expect(cal.slots!.some((x) => x.business === "polar" && x.date === "2026-12-19" && x.time === "11:00")).toBe(false);
  });
});
