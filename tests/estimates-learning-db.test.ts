/**
 * «Сметы учатся на правках» on a real database (model answers mocked): the draft is captured at the parse, an edit is learned 2 minutes
 * later as one event, the rules are stored and deduped, the parser's prompt gets the active lessons and the most similar worked
 * examples, an archived lesson leaves the prompt, «Что не так?» makes a lesson at once and re-parses an untouched estimate, the seed
 * is idempotent.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const queue = vi.hoisted(() => ({ calls: [] as { name: string; data: unknown; opts: unknown }[] }));
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async (name: string, data: unknown, opts: unknown) => { queue.calls.push({ name, data, opts }); return "job"; }), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => {
  const a = await orig<typeof import("@/lib/auth")>();
  if (!box.s) throw new a.HttpError(401, "Нужно войти");
  return box.s;
} }));
/** Model answers by agent; every call is recorded with its input. */
const ai = vi.hoisted(() => ({ by: {} as Record<string, (input: unknown) => unknown>, calls: [] as { key: string; input: unknown }[] }));
vi.mock("@/lib/ai/run-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/ai/run-agent")>()), runAgent: vi.fn(async (key: string, _e: unknown, input: unknown) => {
  ai.calls.push({ key, input });
  const h = ai.by[key];
  return h ? h(input) : { mode: "manual", runId: "r0", reason: "no_credit", reasonText: "x" };
}) }));

const OWNER = "00000000-0000-4000-8000-000000000001";
const sess = () => ({ userId: OWNER, role: "owner", name: "Глеб", job: "manager", businesses: ["homestory", "polar"], flags: { finance: true, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const req = (url: string, method = "GET", body?: unknown) => new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const parsed = (o: { corniceM?: number | null; room?: string } = {}) => ({ mode: "ai", runId: "rp", output: {
  clientName: "Jānis Bērziņš", clientPhone: "+371 29123456", clientAddress: "", place: "Юрмала", delivery: true, montage: true, discountPercent: null, notes: "",
  positions: [{ room: o.room ?? "Virtuve", productType: "curtains", windows: 1, widthM: 2.4, heightM: 2.6, corniceM: o.corniceM === undefined ? 2.6 : o.corniceM, cornice: true, note: "", toCheck: [], extras: [],
    blocks: [{ kind: "tulle", fabric: "Yildiz 102", fold: null }] }],
} });
const TEXT = "Jānis Bērziņš +371 29123456: кухня, окно 2.40×2.60, тюль Yildiz 102, карниз черный кс 2.6, монтаж, доставка Юрмала";

let list: typeof import("@/app/api/estimates/route");
let one: typeof import("@/app/api/estimates/[id]/route");
let learn: typeof import("@/lib/estimates/learn");
let seedM: typeof import("@/lib/estimates/learn-seed");
let dbm: typeof import("@/lib/db");

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  list = await import("@/app/api/estimates/route");
  one = await import("@/app/api/estimates/[id]/route");
  learn = await import("@/lib/estimates/learn");
  seedM = await import("@/lib/estimates/learn-seed");
  await (await import("@/lib/estimates/service")).ensureCatalogSeeded(true);
});
beforeEach(() => { box.s = sess(); ai.calls.length = 0; queue.calls.length = 0; ai.by = { estimate_parser: () => parsed() }; });

const lessonsRows = async () => {
  const { eq } = await import("drizzle-orm");
  return dbm.db().select().from(dbm.schema.designLessons).where(eq(dbm.schema.designLessons.area, "estimates"));
};
const learningRow = async (id: string) => {
  const { eq } = await import("drizzle-orm");
  const [r] = await dbm.db().select().from(dbm.schema.estimateLearning).where(eq(dbm.schema.estimateLearning.estimateId, id));
  return r;
};
const parserInputs = () => ai.calls.filter((c) => c.key === "estimate_parser").map((c) => c.input as { hints?: { rules: string[]; examples: { text: string; result: string }[] } });

describe("estimate learning", () => {
  it("seed: the rules of 15.12 once, a second run adds nothing, a removed rule stays removed", async () => {
    expect(await seedM.seedEstimateLessons()).toBe(10);
    expect(await seedM.seedEstimateLessons()).toBe(0);
    const rows = await lessonsRows();
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.status === "active" && r.business === "homestory" && r.agentKeys.includes("estimate_parser"))).toBe(true);
    expect(rows.map((r) => r.rule).join("\n")).toMatch(/Длина карниза всегда равна ширине окна/);
    const { archiveLesson } = await import("@/lib/ai/loop/lessons");
    await archiveLesson(seedM.SEED_ESTIMATE_LESSONS[8].id, OWNER);
    expect(await seedM.seedEstimateLessons()).toBe(0);
    expect((await lessonsRows()).find((r) => r.id === seedM.SEED_ESTIMATE_LESSONS[8].id)?.status).toBe("archived");
  });

  let firstId = "";
  it("capture: the parser gets the active lessons; the first result is stored as the draft with the lessons it had", async () => {
    const res = await list.POST(req("/api/estimates", "POST", { text: TEXT }));
    expect(res.status).toBe(201);
    const e = (await res.json()).estimate;
    firstId = e.id;
    const [inp] = parserInputs();
    expect(inp.hints!.rules).toHaveLength(9); // 10 seeded, one archived above
    expect(inp.hints!.rules.join("\n")).toMatch(/Длина карниза/);
    expect(inp.hints!.rules.join("\n")).not.toMatch(/В примечания сметы/);
    expect(inp.hints!.examples).toEqual([]);
    // the prompt itself: the parser's facts carry the rules
    const { estimateParserAgent } = await import("@/lib/estimates/parse");
    const c = await estimateParserAgent.context(null, inp as never);
    expect((c.facts as { learned_rules: string[] }).learned_rules[0]).toMatch(/\S/);
    const row = await learningRow(firstId);
    expect(row.sourceText).toBe(TEXT);
    expect(row.lessonIds).toHaveLength(9);
    expect((row.draft as { positions: { flat: Record<string, string> }[] }).positions[0].flat["Карниз"]).toBe("2.6");
    const info = await learn.learnedInfo(firstId);
    expect(info).toMatchObject({ hasText: true });
    expect(info.rules).toHaveLength(9);
  });

  it("an edit session → one learning event 2 minutes after the last edit: diff to the model, rules stored and deduped, the example kept", async () => {
    const e = (await (await one.GET(req(`/api/estimates/${firstId}`), ctx(firstId))).json()).estimate;
    const doc = structuredClone(e.doc);
    doc.positions[0].cornice = 2.4;
    const rail = doc.positions[0].extras.find((x: { rail: boolean }) => x.rail);
    // «карниз черный кс» is read by the code now (owner 15.12, №435): the draft already has the black KS; the owner changes the profile
    expect(rail.variant).toBe("KS, melns");
    rail.variant = "Cabin, melns";
    const t0 = Date.now();
    const r1 = await one.PATCH(req(`/api/estimates/${firstId}`, "PATCH", { doc, rev: e.rev }), ctx(firstId));
    expect(r1.status).toBe(200);
    const saved = (await r1.json()).estimate;
    // a second edit of the same session moves the time
    doc.discount = 5;
    await one.PATCH(req(`/api/estimates/${firstId}`, "PATCH", { doc, rev: saved.rev }), ctx(firstId));
    const row = await learningRow(firstId);
    expect(row.edits).toBe(2);
    expect(row.dueAt!.getTime()).toBeGreaterThanOrEqual(t0 + 119_000);
    expect(queue.calls.filter((c) => c.name === "estimateLearn").length).toBeGreaterThanOrEqual(1);
    const job = queue.calls.find((c) => c.name === "estimateLearn")!.opts as { startAfter: Date };
    expect(job.startAfter.getTime()).toBeGreaterThanOrEqual(row.dueAt!.getTime() - 60_000);
    // not yet due: nothing learned
    expect((await learn.runDueLearning(new Date())).estimates).toBe(0);

    const seedCornice = seedM.SEED_ESTIMATE_LESSONS[0];
    ai.by.estimate_learner = (input) => {
      const i = input as { known: { ref: string; rule: string }[] };
      const ref = i.known.find((k) => k.rule === seedCornice.rule)!.ref;
      return { mode: "ai", runId: "rl", output: { rules: [
        { rule: "«черный кс» в описании карниза → Sliede KS, melns", same: null },
        { rule: "Длина карниза равна ширине окна, если она не названа отдельно", same: ref },
        // the same meaning as the first one, in other words: not a second lesson
        { rule: "«Черный КС» в описании карниза — Sliede KS, melns.", same: null },
      ] } };
    };
    const run = await learn.runDueLearning(new Date(Date.now() + 3 * 60_000));
    expect(run).toMatchObject({ estimates: 1, learned: 1, rules: 3 });
    const call = ai.calls.find((c) => c.key === "estimate_learner")!.input as { diff: string[]; sourceText: string; draft: string[]; final: string[] };
    expect(call.sourceText).toBe(TEXT);
    expect(call.diff.join("\n")).toMatch(/Карниз: «2\.6» → «2\.4»/);
    expect(call.diff.join("\n")).toMatch(/Cabin, melns/);
    expect(call.diff.join("\n")).toMatch(/Скидка: добавлено «5%»/);
    const rows = await lessonsRows();
    expect(rows.filter((r) => /Sliede KS, melns/.test(r.rule))).toHaveLength(1);
    const learned = rows.find((r) => /Sliede KS, melns/.test(r.rule))!;
    expect(learned).toMatchObject({ status: "active", ownerDirect: false, business: "homestory", signalCount: 2 });
    const seeded = rows.find((r) => r.id === seedCornice.id)!;
    expect(seeded.signalCount).toBe(2);
    expect(seeded.rule).toBe(seedCornice.rule); // a learned restatement never replaces the owner's words
    const after = await learningRow(firstId);
    expect(after.events).toBe(1);
    expect(after.dueAt).toBeNull();
    // the worked example: the description without the client's name and phone, the final estimate
    expect(after.example!.text).not.toMatch(/Bērziņš|29123456/);
    expect(after.example!.result).toMatch(/Карниз=2\.4/);
    // nothing more due; the same estimate again without changes → no model call
    expect((await learn.runDueLearning(new Date(Date.now() + 10 * 60_000))).estimates).toBe(0);
    await learn.noteEdit(firstId, { final: true });
    ai.calls.length = 0;
    expect(await learn.runDueLearning(new Date(Date.now() + 1000))).toMatchObject({ estimates: 1, learned: 0 });
    expect(ai.calls.filter((c) => c.key === "estimate_learner")).toHaveLength(0);
  });

  it("the next description gets the learned rule and the most similar past estimate as an example; an archived lesson leaves the prompt", async () => {
    const res = await list.POST(req("/api/estimates", "POST", { text: "спальня, окно 2.0×2.5, тюль Yildiz 102, карниз черный кс, монтаж" }));
    expect(res.status).toBe(201);
    const [inp] = parserInputs();
    expect(inp.hints!.rules.join("\n")).toMatch(/Sliede KS, melns/);
    expect(inp.hints!.examples).toHaveLength(1);
    expect(inp.hints!.examples[0].text).toMatch(/Yildiz 102/);
    expect(inp.hints!.examples[0].result).toMatch(/Карниз=2\.4/);
    const { estimateParserAgent } = await import("@/lib/estimates/parse");
    const c = await estimateParserAgent.context(null, inp as never);
    expect((c.facts as { examples: unknown[] }).examples).toHaveLength(1);

    const learned = (await lessonsRows()).find((r) => /Sliede KS, melns/.test(r.rule))!;
    const route = await import("@/app/api/ai/lessons/[id]/route");
    const r = await route.POST(req(`/api/ai/lessons/${learned.id}`, "POST", { action: "archive" }), { params: Promise.resolve({ id: learned.id }) });
    expect(r.status).toBe(200);
    ai.calls.length = 0;
    await list.POST(req("/api/estimates", "POST", { text: "гостиная, окно 3×2.7, тюль Yildiz 102, карниз черный кс" }));
    expect(parserInputs()[0].hints!.rules.join("\n")).not.toMatch(/Sliede KS, melns/);
  });

  it("«Что не так?» on an untouched estimate: a lesson at once, the estimate is parsed again from its text with it", async () => {
    ai.by.estimate_parser = () => parsed({ corniceM: null });
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: "детская, окно 1.8×2.4, тюль Yildiz 102, карниз" }))).json()).estimate;
    expect(e.doc.positions[0].cornice).toBeNull();
    ai.calls.length = 0;
    ai.by.estimate_parser = (input) => {
      const rules = (input as { hints?: { rules: string[] } }).hints?.rules ?? [];
      return parsed({ corniceM: rules.some((x) => /ширина карниза/i.test(x)) ? 2.4 : null });
    };
    const res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "teach", text: "ширина карниза — это всегда ширина окна", rev: e.rev }), ctx(e.id));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.lesson.rule).toBe("Ширина карниза — это всегда ширина окна");
    expect(j.reparsed).toBe(true);
    expect(j.estimate.doc.positions).toHaveLength(1);
    expect(j.estimate.doc.positions[0].cornice).toBe(2.4);
    expect(parserInputs()[0].hints!.rules).toContain("Ширина карниза — это всегда ширина окна");
    expect(j.learned.rules).toContain("Ширина карниза — это всегда ширина окна");
    const row = (await lessonsRows()).find((r) => r.rule === "Ширина карниза — это всегда ширина окна")!;
    expect(row).toMatchObject({ status: "active", ownerDirect: true, createdBy: OWNER });
    // the re-parse is the new draft: the estimate counts as untouched again
    const { getEstimate } = await import("@/lib/estimates/service");
    expect(await learn.editedSinceDraft(await getEstimate(e.id))).toBe(false);
  });

  it("«Что не так?» on an estimate edited by hand: the lesson only (the same words strengthen it), «Пересчитать по тексту заново» on demand", async () => {
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: "кухня, окно 2.4×2.6, тюль Yildiz 102, карниз" }))).json()).estimate;
    const doc = structuredClone(e.doc);
    doc.positions[0].height = 2.5;
    const saved = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id))).json()).estimate;
    const before = (await lessonsRows()).length;
    ai.calls.length = 0;
    const j = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "teach", text: "Ширина карниза это всегда ширина окна", rev: saved.rev }), ctx(e.id))).json();
    expect(j).toMatchObject({ reparsed: false, canReparse: true, estimate: null });
    expect(j.lesson.existed).toBe(true);
    expect((await lessonsRows()).length).toBe(before);
    expect(parserInputs()).toHaveLength(0);
    const r = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "reparse", rev: saved.rev }), ctx(e.id));
    expect(r.status).toBe(200);
    const rj = await r.json();
    expect(rj.estimate.doc.positions[0].height).toBe(2.6);
    expect(parserInputs()).toHaveLength(1);
  });

  it("an estimate typed by hand has nothing to learn from: no row, no job; «Что не так?» still remembers", async () => {
    const e = (await (await list.POST(req("/api/estimates", "POST", {}))).json()).estimate;
    expect(await learn.noteEdit(e.id)).toBe(false);
    expect(queue.calls).toHaveLength(0);
    const j = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "teach", text: "плиссе по умолчанию — ZALUZI.LV Vegas", rev: e.rev }), ctx(e.id))).json();
    expect(j).toMatchObject({ reparsed: false, canReparse: false });
    expect(j.lesson.rule).toMatch(/^Плиссе по умолчанию/);
  });
});
