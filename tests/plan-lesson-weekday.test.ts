/**
 * П8 × П5: правило владельца «не в субботу» по-настоящему отсеивает слоты (`planWindow`) и в плане ИИ, и в ротации без ключа,
 * и при «Да» → «в слот» (`nextSlot`). Правило — урок с жёстким ограничением (`quiet_hours`, дни недели). `lessonsFor` для
 * `content_plan_writer` отдаёт его модели; ✕ в «Чему научился ИИ» возвращает слоты.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env"), loop: typeof import("@/lib/ai/loop");
let pd: typeof import("@/lib/content/d/plan-data"), pl: typeof import("@/lib/content/d/plan"), pure: typeof import("@/lib/content/d/pure"), posts: typeof import("@/lib/posts"), cons: typeof import("@/lib/ai/loop/constraints");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
let owner: Sess;
let from = "";

const nextMonday = () => { const d = new Date(Date.now() + 8 * 86_400_000); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const weekdayOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
const satOf = (f: string) => pure.addDaysYmd(f, 5);

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); loop = await import("@/lib/ai/loop");
  await import("@/lib/content/d/agents"); await import("@/lib/content/kinds");
  pd = await import("@/lib/content/d/plan-data"); pl = await import("@/lib/content/d/plan"); pure = await import("@/lib/content/d/pure"); posts = await import("@/lib/posts"); cons = await import("@/lib/ai/loop/constraints");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate design_lessons, ai_proposals, approvals, automation_rules, content_ideas, plan_runs, posts, brand, settings restart identity cascade`);
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  owner = { userId: u.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as unknown as Sess;
  from = nextMonday();
  // сетка бренда: каждый день, в том числе суббота и воскресенье
  const b = await posts.getBrand("polar");
  await D().update(S().brand).set({ postingSlots: [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({ weekday, time: "12:00", format: "post" as const })) }).where(eq(S().brand.id, b.id));
  client.setFixtureClient(null);
});

const noSaturday = (business: "polar" | "homestory" | null = "polar") => loop.createLesson({
  business, area: "plan", rule: "Не планировать и не публиковать по субботам", kind: "rule", agentKeys: ["content_plan_writer"], fns: ["content.slot", "content.plan", "post.publish"],
  constraint: { type: "quiet_hours", weekdays: [6] }, ownerDirect: true,
});

describe("planWindow: правило «не в субботу» отсеивает слоты", () => {
  it("без правила суббота в окне есть; с правилом её нет, остальные дни целы, причина записана", async () => {
    const before = await pd.planWindow("polar", from, 7);
    expect(before.slots.some((s) => s.date === satOf(from))).toBe(true);
    expect(before.slots).toHaveLength(7);
    expect(before.skippedByRules).toEqual([]);

    await noSaturday();
    const w = await pd.planWindow("polar", from, 7);
    expect(w.slots.some((s) => weekdayOf(s.date) === 6)).toBe(false);
    expect(w.slots).toHaveLength(6);
    expect(w.skippedByRules).toEqual([expect.objectContaining({ date: satOf(from), time: "12:00", rule: expect.stringContaining("суббот") })]);
  });

  it("правило другого бизнеса не мешает; правило «для обоих» (без бизнеса) действует; ✕ возвращает слоты", async () => {
    await noSaturday("homestory");
    expect((await pd.planWindow("polar", from, 7)).slots).toHaveLength(7);
    const both = await noSaturday(null);
    expect((await pd.planWindow("polar", from, 7)).slots).toHaveLength(6);
    await loop.archiveLesson(both.id, owner.userId);
    expect((await pd.planWindow("polar", from, 7)).slots).toHaveLength(7);
  });
});

describe("lessonsFor и план ИИ", () => {
  it("content_plan_writer получает правило в контекст; в списке слотов субботы нет; идеи не попадают на субботу", async () => {
    const lesson = await noSaturday();
    const rules = await loop.lessonsFor("content_plan_writer", "polar", "content.slot");
    expect(rules.map((r) => r.id)).toContain(lesson.id);
    expect(loop.aiWillLearn("content.slot")).toBe(true);

    const f = fixture((params) => {
      const n = Number(/expected_count\\*"?:\s*(\d+)/.exec(JSON.stringify(params))?.[1] ?? 0);
      const rubs = ["education", "experience", "community", "results"];
      const topics = ["Как войти в холодную воду по шагам", "Один день в клубе от входа до выхода", "Утро в клубе и подготовка купелей", "Что гости говорят после сеанса", "Дыхание перед купелью просто", "Команда клуба и кто встречает"];
      return { ideas: Array.from({ length: n }, (_, i) => ({ slot: i + 1, rubric: rubs[i % rubs.length], title: topics[i % topics.length], hook: "", cta: "", why: "Обучение новичков {r:a}" })) };
    });
    client.setFixtureClient(f.client);
    const run = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from });
    const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.userId });
    expect(done.status).toBe("done");
    const prompt = promptText(f.calls[0]);
    expect(prompt).toContain("owner_rules");
    expect(prompt).toContain("по субботам");
    expect(prompt).not.toContain(pure.labelYmd(satOf(from))); // «сб 28 ноя» в слотах нет
    const ideas = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, run.id));
    expect(ideas).toHaveLength(6);
    expect(ideas.every((i) => cons.rigaClock(i.plannedAt!).weekday !== 6)).toBe(true);
  });

  it("без ИИ-ключа (ротация) суббота тоже не планируется; если все слоты под правилом — честная заметка", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    await noSaturday();
    // rotation placeholders exist only in Russian: a ru plan gets them, an lv plan stays empty with a note (owner 07.12, as in SA)
    const lvRun = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from, language: "lv" } as never);
    const lvDone = await pl.executePlanRun(lvRun.id, { kind: "user", id: owner.userId });
    const lvIdeas = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, lvDone.id));
    expect(lvIdeas).toHaveLength(0);
    await D().execute(sql`truncate content_ideas, plan_runs restart identity cascade`);
    const run = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from, language: "ru" } as never);
    const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.userId });
    const ideas = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, done.id));
    expect(ideas.length).toBeGreaterThan(0);
    expect(ideas.every((i) => cons.rigaClock(i.plannedAt!).weekday !== 6)).toBe(true);
    // правило «все дни» оставляет пустое окно, и заметка говорит почему
    await D().execute(sql`truncate design_lessons, content_ideas, plan_runs restart identity cascade`);
    await loop.createLesson({ business: "polar", area: "plan", rule: "Не публиковать никогда", kind: "rule", fns: ["content.slot"], constraint: { type: "quiet_hours", weekdays: [0, 1, 2, 3, 4, 5, 6] }, ownerDirect: true });
    const run2 = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from, language: "ru" } as never);
    const done2 = await pl.executePlanRun(run2.id, { kind: "user", id: owner.userId });
    const res = done2.result as { perBusiness: Record<string, { note?: string; ideaIds: string[] }> };
    expect(res.perBusiness.polar.ideaIds).toHaveLength(0);
    expect(res.perBusiness.polar.note).toMatch(/правила/);
  });
});

describe("«Да» → в слот (nextSlot) учитывает правило", () => {
  it("ближайшие слоты на 3 недели вперёд: с правилом суббот нет, без правила они есть", async () => {
    const start = fromZonedTime(`${from}T00:00:00`, "Europe/Riga");
    const wd = (d: Date) => cons.rigaClock(d).weekday;
    const run = async () => { const out: number[] = []; let cur = start; for (let i = 0; i < 18; i++) { const at = await posts.nextSlot("post", cur, "polar"); out.push(wd(at)); cur = new Date(at.getTime() + 60_000); } return out; };
    expect(await run()).toContain(6);
    await noSaturday();
    const after = await run();
    expect(after).not.toContain(6);
    expect(after).toContain(0);
  });
  it("все слоты и запасной слот запрещены правилами — честно «нет свободного слота по вашим правилам», без нарушения", async () => {
    await loop.createLesson({ business: "polar", area: "plan", rule: "Пока ничего не публикуем", kind: "rule", fns: ["content.slot"], constraint: { type: "quiet_hours", weekdays: [0, 1, 2, 3, 4, 5, 6] }, ownerDirect: true });
    const start = fromZonedTime(`${from}T00:00:00`, "Europe/Riga");
    await expect(posts.nextSlot("post", start, "polar")).rejects.toThrow(/Нет свободного слота по вашим правилам/);
    await expect(posts.nextSlot("post", start, "polar")).rejects.toBeInstanceOf(posts.NoSlotError);
  });
  it("запасной слот (через час) тоже проверяется правилом", async () => {
    // у бренда нет слотов — остаётся только запасной; в субботу он запрещён правилом
    await D().execute(sql`update brand set posting_slots = '[]'::jsonb`);
    await noSaturday();
    const sat = fromZonedTime(`${satOf(from)}T10:00:00`, "Europe/Riga");
    await expect(posts.nextSlot("post", sat, "polar")).rejects.toThrow(/по вашим правилам/);
    const mon = fromZonedTime(`${from}T10:00:00`, "Europe/Riga");
    expect((await posts.nextSlot("post", mon, "polar")).getTime()).toBe(mon.getTime() + 3_600_000);
  });
});
