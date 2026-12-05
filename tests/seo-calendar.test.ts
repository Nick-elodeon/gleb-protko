/**
 * «SEO → Календарь»: plan from keywords + demand + positions, AI titles (fixture model), «Сделать черновик» → content idea with details.seo,
 * statuses following the idea, brands never mixed. Private test DB, no network.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env"), C: typeof import("@/lib/search/calendar");
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, businesses: ("polar" | "homestory")[] = ["polar", "homestory"], role: "owner" | "viewer" = "owner"): Sess =>
  ({ userId, role, name: "T", job: role as never, businesses, flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess;
const NOW = new Date("2026-12-05T08:00:00Z");

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); C = await import("@/lib/search/calendar");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });

async function seed() {
  const { db, schema } = dbm;
  const exp = new Date(NOW.getTime() + 20 * 86_400_000);
  await db().insert(schema.kwKeywords).values([
    { business: "homestory", lang: "lv", text: "aizkari rīgā", normalized: "aizkari rīgā", cluster: "Aizkari", intent: "hot" },
    { business: "homestory", lang: "lv", text: "blackout aizkari", normalized: "blackout aizkari", cluster: "Blackout", intent: "warm" },
    { business: "homestory", lang: "lv", text: "kā mazgāt aizkarus", normalized: "kā mazgāt aizkarus", cluster: "Kopšana", intent: "info" },
    { business: "homestory", lang: "lv", text: "konkurents", normalized: "konkurents", cluster: "x", intent: "competitor_brand" },
    { business: "polar", lang: "lv", text: "ledus vanna", normalized: "ledus vanna", cluster: "Ledus", intent: "hot" },
  ]);
  await db().insert(schema.kwDemandCache).values([
    { keyword: "aizkari rīgā", lang: "lv", source: "google", status: "ok", avgMonthly: 600, competition: "HIGH", fetchedAt: NOW, expiresAt: exp },
    { keyword: "blackout aizkari", lang: "lv", source: "google", status: "ok", avgMonthly: 250, fetchedAt: NOW, expiresAt: exp },
    { keyword: "ledus vanna", lang: "lv", source: "google", status: "ok", avgMonthly: 90, fetchedAt: NOW, expiresAt: exp },
  ]);
}

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await dbm.db().insert(dbm.schema.users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = sess(o.id);
  client.setFixtureClient(null);
  await seed();
});

const textReply = (obj: unknown) => ({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: JSON.stringify(obj) }], usage: { input_tokens: 500, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

describe("build", () => {
  it("builds from the business's own keywords only, AI titles applied, days suggested", async () => {
    const f = fixture(() => textReply({ topics: [{ n: 1, title: "Aizkari Rīgā: kā izvēlēties", cluster: "Aizkari" }, { n: 2, title: "Blackout aizkari guļamistabai", cluster: "Blackout" }] }));
    client.setFixtureClient(f.client);
    const r = await C.buildCalendar(owner, "homestory", { now: NOW });
    expect(r).toMatchObject({ added: 3, ai: "used" });
    const v = await C.calendarView(owner, "homestory", NOW);
    expect(v.topics.map((t) => t.keyword)).toEqual(["aizkari rīgā", "blackout aizkari", "kā mazgāt aizkarus"]);
    expect(v.topics[0]).toMatchObject({ title: "Aizkari Rīgā: kā izvēlēties", kind: "page", intent: "local", priority: 1, volume: 600, status: "idea" });
    expect(v.topics.every((t) => t.date && t.date > "2026-12-07")).toBe(true);
    expect(f.calls).toHaveLength(1);
    const seen = promptText(f.calls[0]);
    expect(seen).toContain("aizkari rīgā");
    expect(seen).not.toContain("ledus vanna");
    expect(seen).not.toContain("konkurents");
    expect(f.calls[0].params.model).toBeTruthy();
    // the other brand has its own empty plan
    expect((await C.calendarView(owner, "polar", NOW)).topics).toEqual([]);
  });
  it("works without AI (no key): titles are the phrases, nothing is invented, a second build adds nothing", async () => {
    const r = await C.buildCalendar(owner, "polar", { ai: false, now: NOW });
    expect(r).toMatchObject({ added: 1, ai: "off" });
    expect((await C.calendarView(owner, "polar", NOW)).topics[0]).toMatchObject({ title: "Ledus vanna", cluster: "Ledus" });
    expect((await C.buildCalendar(owner, "polar", { ai: false, now: NOW })).added).toBe(0);
  });
  it("a refusal of the model still gives the plan", async () => {
    client.setFixtureClient(null);
    process.env.ANTHROPIC_API_KEY = ""; envm.resetEnvCache();
    const r = await C.buildCalendar(owner, "homestory", { now: NOW });
    expect(r.added).toBe(3);
    expect(["off", "failed"]).toContain(r.ai);
  });
  it("writes need the right and the business", async () => {
    const [u] = await dbm.db().insert(dbm.schema.users).values({ email: "v@t.l", name: "v", passwordHash: "x", role: "viewer", job: "viewer" as never }).returning();
    await expect(C.buildCalendar(sess(u.id, ["homestory"], "viewer"), "homestory", { ai: false })).rejects.toThrow();
    await expect(C.buildCalendar(sess(owner.userId, ["homestory"]), "polar", { ai: false })).rejects.toThrow();
  });
});

describe("topics", () => {
  it("«Сделать черновик» makes a content idea (source seo, details.seo) once and the topic follows it", async () => {
    await C.buildCalendar(owner, "homestory", { ai: false, now: NOW });
    const t = (await C.calendarView(owner, "homestory", NOW)).topics[0];
    const a = await C.makeDraft(owner, "homestory", t.id);
    const b = await C.makeDraft(owner, "homestory", t.id);
    expect(a).toMatchObject({ created: true }); expect(b).toEqual({ ideaId: a.ideaId, created: false });
    const [idea] = await dbm.db().select().from(dbm.schema.contentIdeas).where(eq(dbm.schema.contentIdeas.id, a.ideaId));
    expect(idea).toMatchObject({ source: "seo", business: "homestory", status: "planned" });
    expect(idea.details).toMatchObject({ seo: { keyword: t.keyword, intent: t.intent, cluster: t.cluster, volume: 600, lang: "lv" } });
    expect(idea.plannedAt).toBeTruthy();
    expect((await C.calendarView(owner, "homestory", NOW)).topics.find((x) => x.id === t.id)).toMatchObject({ status: "in_work", ideaId: a.ideaId });
    await dbm.db().update(dbm.schema.contentIdeas).set({ status: "done" }).where(eq(dbm.schema.contentIdeas.id, a.ideaId));
    expect((await C.calendarView(owner, "homestory", NOW)).topics.find((x) => x.id === t.id)!.status).toBe("done");
    await dbm.db().update(dbm.schema.contentIdeas).set({ status: "dropped" }).where(eq(dbm.schema.contentIdeas.id, a.ideaId));
    expect((await C.calendarView(owner, "homestory", NOW)).topics.find((x) => x.id === t.id)).toMatchObject({ status: "idea", ideaId: null });
  });
  it("a topic of one brand cannot be drafted from the other", async () => {
    await C.buildCalendar(owner, "homestory", { ai: false, now: NOW });
    const t = (await C.calendarView(owner, "homestory", NOW)).topics[0];
    await expect(C.makeDraft(owner, "polar", t.id)).rejects.toThrow(/не найдена/);
  });
  it("status, day and title change; bad input is refused; remove and add from keyword ideas", async () => {
    await C.buildCalendar(owner, "polar", { ai: false, now: NOW });
    const t = (await C.calendarView(owner, "polar", NOW)).topics[0];
    expect(await C.updateTopic(owner, "polar", t.id, { status: "done", date: "2026-12-24", title: "Новое название темы" })).toMatchObject({ status: "done", date: "2026-12-24", title: "Новое название темы" });
    await expect(C.updateTopic(owner, "polar", t.id, { date: "24.12.2026" })).rejects.toThrow(/дата/i);
    expect((await C.updateTopic(owner, "polar", t.id, { date: null })).date).toBeNull();
    const added = await C.addTopicsFromIdeas(owner, "polar", [{ keyword: "ice bath riga", lang: "en", volume: 70 }, { keyword: "Ledus vanna", lang: "lv" }, { keyword: "cold plunge riga", lang: "en" }], NOW);
    expect(added.added).toBe(2); // «Ledus vanna» was already in the plan
    expect((await C.addTopicsFromIdeas(owner, "polar", [{ keyword: "ice bath riga", lang: "en" }], NOW)).added).toBe(0);
    await C.removeTopic(owner, "polar", t.id);
    expect((await C.calendarView(owner, "polar", NOW)).topics.map((x) => x.id)).toEqual(expect.arrayContaining(["en:ice bath riga"]));
    await expect(C.removeTopic(owner, "polar", t.id)).rejects.toThrow();
  });
});
