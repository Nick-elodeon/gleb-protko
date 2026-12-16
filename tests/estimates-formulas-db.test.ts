/**
 * «Правила расчёта» on a real database (owner 16.12): a new version of a calculation formula applies to NEW estimates at once (no
 * deploy), existing estimates keep what they were made with (their frozen rules, «Подобрать строки», «Обновить цены»); history and
 * «Вернуть эту версию»; the impact on the last estimates and the golden set («эталон изменится»); «Только эта смета» keeps every hand
 * edit; «Ждёт доработки» with the owner's Telegram notification; the golden set's hand edits and examples; rights (owner + estimator);
 * the assistant classifying a correction (model mocked) and never applying a method by itself.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));
const ai = vi.hoisted(() => ({ by: {} as Record<string, (input: unknown) => unknown> }));
vi.mock("@/lib/ai/run-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/ai/run-agent")>()), runAgent: vi.fn(async (key: string, _e: unknown, input: unknown) => {
  const h = ai.by[key];
  return h ? h(input) : { mode: "manual", runId: "r0", reason: "no_credit", reasonText: "x" };
}) }));
const sent = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@/lib/notify/telegram", async (orig) => ({ ...(await orig<typeof import("@/lib/notify/telegram")>()), deliverTelegram: vi.fn(async (id: string) => { sent.ids.push(id); }) }));

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const sess = (role: string, businesses: string[] = ["homestory", "polar"], userId = OWNER) =>
  ({ userId, role, name: role === "owner" ? "Глеб" : "Сметчик", job: role === "staff" ? "master" : "manager", businesses, flags: { finance: role === "owner", health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const req = (url: string, method = "GET", body?: unknown) => new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/estimates/service");
let F: typeof import("@/lib/estimates/formulas/service");
let store: typeof import("@/lib/estimates/formulas/store");
let fill: typeof import("@/lib/estimates/fill");
let route: typeof import("@/app/api/estimates/formulas/route");
let one: typeof import("@/app/api/estimates/[id]/route");
let asst: typeof import("@/lib/estimates/assistant");

const WINDOW = { positions: [{ title: "Virtuve", openings: [{ width: 3.38, height: 2.6 }], items: [{ type: "curtain" as const, fabric: "Blek 24", panels: 2 as const, ratio: 2 }, { type: "cornice" as const, profile: "KS balts" }] }], montage: true };
const HOOKS2 = "полотна × (округлить_вверх(ширина ÷ полотна × крючков_на_метр) + 2)";
const owner = { id: OWNER, name: "Глеб" };

/** A new estimate as the panel makes one from a description: today's rules (with the formulas in force), smart fill, created. */
async function newEstimate() {
  const { rules, catalog } = await svc.calcContext();
  const { newDoc } = await import("@/lib/estimates/blank");
  const blank = newDoc({}, rules);
  blank.positions = [];
  const { doc } = fill.fillDoc(structuredClone(WINDOW), rules, catalog, blank);
  return svc.createEstimate({ doc, source: "text" }, { id: OWNER });
}
const hooksOf = (e: { doc: import("@/lib/estimates/types").EstimateDoc }) => e.doc.positions[0].blocks[0].lines.hooks.qty;

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  svc = await import("@/lib/estimates/service");
  F = await import("@/lib/estimates/formulas/service");
  store = await import("@/lib/estimates/formulas/store");
  fill = await import("@/lib/estimates/fill");
  route = await import("@/app/api/estimates/formulas/route");
  one = await import("@/app/api/estimates/[id]/route");
  asst = await import("@/lib/estimates/assistant");
  await svc.ensureCatalogSeeded(true);
  await dbm.db().insert(dbm.schema.users).values({ id: OWNER, email: "owner@hs.lv", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" } as never);
});
beforeEach(async () => {
  box.s = sess("owner");
  ai.by = {};
  await dbm.db().delete(dbm.schema.estimateFormulas);
  store.invalidateFormulas();
});

describe("a changed method applies to new estimates only", () => {
  it("new version at once (no deploy, cache dropped); new estimates freeze it; the old one keeps version 1 in every action", async () => {
    const old = await newEstimate();
    expect(hooksOf(old)).toBe(52);
    expect((old.rulesSnap as { formulas?: unknown }).formulas).toBeUndefined();
    const v = await F.applyFormula({ key: "curtain.hooks", text: HOOKS2, note: "по 2 запасных крючка на полотно" }, owner);
    expect(v.version).toBe(2);
    expect(await store.currentFormulas()).toEqual({ "curtain.hooks": { text: HOOKS2, version: 2 } });
    expect((await svc.loadRules()).formulas?.["curtain.hooks"]?.version).toBe(2);
    const audit = await dbm.db().select().from(dbm.schema.auditLog);
    expect(audit.some((a) => a.entityType === "estimate_formula" && a.entityId === "curtain.hooks")).toBe(true);

    const fresh = await newEstimate();
    expect(hooksOf(fresh)).toBe(56);
    expect((fresh.rulesSnap as { formulas: Record<string, { version: number }> }).formulas["curtain.hooks"].version).toBe(2);
    expect(fresh.doc.positions[0].blocks[0].lines.hooks.why).toContain("версия 2");

    // the existing estimate: «Подобрать строки», «Обновить цены», its calculation — still version 1
    const p = await svc.suggestPosition(old.id, old.rev, old.doc.positions[0].id);
    expect(hooksOf(p.estimate)).toBe(52);
    const r = await svc.refreshPrices(old.id, p.estimate.rev);
    expect(hooksOf(r.estimate)).toBe(52);
    expect((r.estimate.rulesSnap as { formulas?: unknown }).formulas).toBeUndefined();
    expect(r.estimate.totalCents).toBe(old.totalCents);
  });

  it("history and «Вернуть эту версию»: back to the program's version 1, then to version 2; nothing is rewritten", async () => {
    await F.applyFormula({ key: "curtain.hooks", text: HOOKS2, note: "запас" }, owner);
    const back = await F.rollbackFormula("curtain.hooks", 1, "", owner);
    expect(back.version).toBe(3);
    expect(await store.currentFormulas()).toEqual({});
    expect(hooksOf(await newEstimate())).toBe(52);
    const again = await F.rollbackFormula("curtain.hooks", 2, "снова запас", owner);
    expect(again).toMatchObject({ version: 4, text: HOOKS2 });
    const slot = (await F.listFormulas()).find((s) => s.key === "curtain.hooks")!;
    expect(slot.history.map((h) => [h.version, h.source, h.fromVersion])).toEqual([[4, "rollback", 2], [3, "rollback", 1], [2, "editor", null], [1, "seed", null]]);
    expect(slot.current).toMatchObject({ version: 4, who: "Глеб", note: "снова запас" });
    await expect(F.rollbackFormula("curtain.hooks", 2, "", owner)).rejects.toMatchObject({ status: 422 });
  });

  it("a formula is checked: unknown word, a word this rule has no value for, the same text → 422 with a RU message", async () => {
    await expect(F.applyFormula({ key: "curtain.hooks", text: "полотна × крючкков" }, owner)).rejects.toMatchObject({ status: 422 });
    await expect(F.applyFormula({ key: "curtain.hooks", text: "отрезы × 2" }, owner)).rejects.toThrow(/Здесь нет значения для: отрезы/);
    await expect(F.applyFormula({ key: "curtain.hooks", text: "полотна × округлить_вверх(ширина ÷ полотна × крючков_на_метр)" }, owner)).rejects.toThrow(/не изменилась/);
    await expect(F.applyFormula({ key: "nope", text: "1" }, owner)).rejects.toMatchObject({ status: 422 });
  });
});

describe("impact, golden set, «Только эта смета»", () => {
  it("impact on the last estimates and every golden one: changed totals, golden ones flagged", async () => {
    const a = await newEstimate(), b = await newEstimate();
    await dbm.db().insert(dbm.schema.estimateGolden).values({ estimateId: a.id, number: a.number, totalCents: a.totalCents });
    const { impact, here } = await F.impactOf("curtain.hooks", HOOKS2, { estimateId: b.id });
    expect(impact.checked).toBeGreaterThanOrEqual(2);
    expect(impact.golden).toBe(1);
    expect(impact.goldenChanged).toBe(1);
    const ra = impact.changed.find((x) => x.id === a.id)!;
    expect(ra).toMatchObject({ golden: true, number: a.number });
    expect(ra.after - ra.before).toBe(4 * 6); // 4 more hooks × 0.06 €
    expect(impact.changed.find((x) => x.id === b.id)!.golden).toBe(false);
    expect(here!.after - here!.before).toBe(24);
    expect(here!.changes.some((c) => /52/.test(c.before ?? "") && /56/.test(c.after ?? ""))).toBe(true);
    // nothing was saved by a preview
    expect(await store.currentFormulas()).toEqual({});
  });

  it("«Только эта смета»: the formula only in its frozen rules, every hand edit kept; new estimates and the registry unchanged", async () => {
    const e = await newEstimate();
    const doc = structuredClone(e.doc);
    doc.positions[0].blocks[0].lines.fabric.qty = 9.9; // typed by hand
    doc.positions[0].blocks[0].lines.work.price = 420; // a price typed by hand
    const { newExtra } = await import("@/lib/estimates/blank");
    doc.positions[0].extras.push(newExtra({ name: "Подъём на 5 этаж", qty: 1, price: 2500 }));
    const saved = await svc.saveEstimate(e.id, doc, e.rev);
    const { applyToEstimate } = await import("@/lib/estimates/formulas/apply");
    const after = await applyToEstimate(e.id, saved.rev, "curtain.hooks", HOOKS2, 0);
    const b = after.doc.positions[0].blocks[0].lines;
    expect(b.hooks.qty).toBe(56);
    expect(b.fabric.qty).toBe(9.9);
    expect(b.work.price).toBe(420);
    expect(after.doc.positions[0].extras.some((x) => x.name === "Подъём на 5 этаж" && x.price === 2500)).toBe(true);
    expect((after.rulesSnap as { formulas: Record<string, { version: number }> }).formulas["curtain.hooks"].version).toBe(0);
    expect(await store.currentFormulas()).toEqual({});
    expect(hooksOf(await newEstimate())).toBe(52);
  });

  it("golden set: hand edits found in the document, the worked example in the knowledge base, the diff queued for the learner", async () => {
    const e = await newEstimate();
    const shape = await import("@/lib/estimates/learn-shape");
    await dbm.db().insert(dbm.schema.estimateLearning).values({ estimateId: e.id, sourceText: "кухня 3.38 × 2.6 блэкаут Blek 24 пара, карниз KS", draft: shape.shapeOf(e.doc) as never });
    const doc = structuredClone(e.doc);
    doc.positions[0].blocks[0].lines.fabric.qty = 7.5;
    const saved = await svc.saveEstimate(e.id, doc, e.rev);
    const { sql } = await import("drizzle-orm");
    // the migration's own statement
    await dbm.db().execute(sql`INSERT INTO "estimate_golden" ("estimate_id", "number", "total_cents", "snapshot") SELECT "id", "number", "total_cents", jsonb_build_object('doc', "doc", 'rulesSnap', "rules_snap", 'sourceText', "source_text", 'status', "status") FROM "estimates" WHERE "status" <> 'archived' ON CONFLICT ("estimate_id") DO NOTHING`);
    const res = await F.prepareGolden();
    expect(res.prepared).toBeGreaterThanOrEqual(1);
    const g = (await F.listGolden()).find((x) => x.estimateId === e.id)!;
    expect(g.edits.some((x) => /Окно 1 · Virtuve · Audums Blek 24: количество .* → 7.5/.test(x))).toBe(true);
    expect(g.totalCents).toBe(saved.totalCents);
    const { eq } = await import("drizzle-orm");
    const [lr] = await dbm.db().select().from(dbm.schema.estimateLearning).where(eq(dbm.schema.estimateLearning.estimateId, e.id));
    expect(lr.example?.text).toContain("Blek 24");
    expect(lr.dueAt).not.toBeNull();
    expect((await F.prepareGolden()).prepared).toBe(0); // one-off: idempotent
  });
});

describe("«Ждёт доработки» and rights", () => {
  it("a request: a row with status, the owner gets a Telegram notification; status новая → в работе → сделано", async () => {
    sent.ids.length = 0;
    const e = await newEstimate();
    const r = await F.queueRequest({ estimateId: e.id, text: "двойной бархат считай с подкладкой по-другому", summary: "Нужен отдельный расчёт подкладки для двойного бархата" }, { id: null, name: "Сметчик" });
    expect(r).toMatchObject({ status: "new", estimateNumber: e.number, who: "Сметчик" });
    const { eq } = await import("drizzle-orm");
    const n = await dbm.db().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "estimate_method_request"));
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ userId: OWNER, title: `Смета №${e.number}: расчёт ждёт доработки` });
    expect(sent.ids).toContain(n[0].id);
    const { notificationHref } = await import("@/lib/notify/telegram");
    expect(notificationHref(n[0])).toBe("/orders/estimates/rules?tab=queue");
    expect((await F.setRequestStatus(r.id, "in_progress")).status).toBe("in_progress");
    const res = await route.POST(req("/api/estimates/formulas", "POST", { op: "request", id: r.id, status: "done" }));
    expect(res.status).toBe(200);
    expect((await res.json()).requests[0].status).toBe("done");
  });

  it("owner and estimator may change formulas; a reader, staff and Polar's manager get 403; readers see the page", async () => {
    const body = { op: "apply", key: "cornice.brackets", text: "макс(2; округлить(карниз × кронштейнов_на_метр) + 1)", note: "+1" };
    box.s = sess("manager", ["homestory"], "00000000-0000-4000-8000-0000000000b2");
    let res = await route.POST(req("/api/estimates/formulas", "POST", body));
    expect(res.status).toBe(200);
    expect((await res.json()).applied.version).toBe(2);
    for (const s of [sess("viewer", ["homestory"]), sess("staff", ["homestory"]), sess("manager", ["polar"])]) {
      box.s = s;
      res = await route.POST(req("/api/estimates/formulas", "POST", { ...body, text: "3" }));
      expect(res.status, (s as { role: string }).role).toBe(403);
    }
    box.s = sess("viewer", ["homestory"]);
    res = await route.GET();
    expect(res.status).toBe(200);
    const g = await res.json();
    expect(g.canEdit).toBe(false);
    expect(g.slots.find((x: { key: string }) => x.key === "cornice.brackets").current.version).toBe(2);
    box.s = sess("owner");
    res = await route.POST(req("/api/estimates/formulas", "POST", { op: "preview", key: "cornice.brackets", text: "отрезы" }));
    expect(res.status).toBe(422);
  });
});

describe("the assistant classifies «что не так» (model mocked) and never applies a method by itself", () => {
  const answer = (o: Record<string, unknown>) => () => ({ mode: "ai", runId: "ra", output: asst.AssistantOutput.parse(o) });
  const ask = async (id: string, rev: number, text: string) => {
    const res = await one.POST(req(`/api/estimates/${id}`, "POST", { action: "assistant", text, rev }), ctx(id));
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    return body.proposal as import("@/lib/estimates/assistant-types").AssistantProposal;
  };

  it("METHOD → which formula, было → стало, this estimate and the impact; «Только эта смета» / «Применить для всех новых смет»", async () => {
    const e = await newEstimate();
    ai.by.estimate_assistant = answer({ summary: "Крючков на полотно на 2 больше", kind: "method", ops: [{ op: "setPosition", pos: 1, height: 2.7 }],
      method: { key: "curtain.hooks", formula: HOOKS2, was: "15 на метр на полотно", now: "плюс 2 запасных на полотно", why: "всегда не хватает" } });
    const p = await ask(e.id, e.rev, "крючков всегда не хватает, клади по 2 запасных на каждое полотно");
    expect(p.kind).toBe("method");
    expect(p.method).toMatchObject({ key: "curtain.hooks", formulaAfter: expect.stringContaining("+ 2"), why: "всегда не хватает" });
    expect(p.method!.here).toMatchObject({ before: e.totalCents, after: e.totalCents + 24 });
    expect(p.method!.impact.checked).toBeGreaterThanOrEqual(1);
    expect(p.changes).toEqual([]); // the ops of a method proposal are dropped: the formula recalculates
    expect(await store.currentFormulas()).toEqual({}); // nothing applied by itself
    // «Только эта смета»
    let res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant_method", proposalId: p.id, rev: e.rev, scope: "this" }), ctx(e.id));
    let body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.version).toBeNull();
    expect(hooksOf(body.estimate)).toBe(56);
    expect(await store.currentFormulas()).toEqual({});
    // a second proposal: «Применить для всех новых смет»
    const p2 = await ask(e.id, body.estimate.rev, "и для всех новых так же");
    res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant_method", proposalId: p2.id, rev: body.estimate.rev, scope: "all" }), ctx(e.id));
    body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.version).toBe(2);
    const slot = (await F.listFormulas()).find((s) => s.key === "curtain.hooks")!;
    expect(slot.current).toMatchObject({ version: 2, source: "assistant", estimateNumber: e.number, note: "всегда не хватает" });
    expect(hooksOf(await newEstimate())).toBe(56);
    // a reader may not
    box.s = sess("viewer", ["homestory"]);
    res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant_method", proposalId: p2.id, rev: body.estimate.rev, scope: "all" }), ctx(e.id));
    expect(res.status).toBe(403);
  });

  it("CANNOT → «Ждёт доработки» at once with the owner's notification; a formula that does not read → the same", async () => {
    const e = await newEstimate();
    const before = (await F.listRequests()).length;
    ai.by.estimate_assistant = answer({ summary: "Нужна доработка", kind: "cannot", cannot: "Учитывать стыковку рисунка ткани — такого слова в расчёте нет" });
    const p = await ask(e.id, e.rev, "у ткани с рисунком надо учитывать раппорт");
    expect(p.kind).toBe("cannot");
    expect(p.queued?.text).toContain("стыковку рисунка");
    ai.by.estimate_assistant = answer({ summary: "x", kind: "method", method: { key: "curtain.hooks", formula: "раппорт × 2", was: "a", now: "b", why: "c" } });
    const p2 = await ask(e.id, e.rev, "крючки считай по раппорту");
    expect(p2.kind).toBe("cannot");
    expect(p2.queued?.text).toMatch(/не записывается формулой/);
    expect((await F.listRequests()).length).toBe(before + 2);
  });

  it("NUMBER → «и для всех новых смет» makes it the default (the existing «Правило для новых смет»); LESSON → rule as before", async () => {
    const e = await newEstimate();
    ai.by.estimate_assistant = answer({ summary: "Крючков 16 на метр", kind: "number", ops: [], number: { key: "smart:hooksPerM", value: 16 } });
    const p = await ask(e.id, e.rev, "крючков бери 16 на метр, всегда");
    expect(p.number).toMatchObject({ key: "smart:hooksPerM", value: 16, current: 15 });
    const res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant_apply", proposalId: p.id, rev: e.rev, defaults: true }), ctx(e.id));
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const rules = await svc.loadRules();
    expect((rules.smart as { hooksPerM: number }).hooksPerM).toBe(16);
    ai.by.estimate_assistant = answer({ summary: "x", kind: "lesson", rule: "MV всегда считай без запаса", ops: [] });
    const p2 = await ask(e.id, (await svc.getEstimate(e.id)).rev, "MV всегда считай без запаса");
    expect(p2.kind).toBe("lesson");
    expect(p2.rule?.text).toBe("MV всегда считай без запаса");
    // back to 15 for the other tests
    await svc.saveDefault("smart:hooksPerM", 15, "test");
  });
});
