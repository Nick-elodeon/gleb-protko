/**
 * «Помощник сметы» on a real database (model answers mocked): any free-form request against the current estimate → a proposal
 * («было → стало», totals) that saves nothing; «Применить» applies the stored ops (re-run on a changed estimate, 409 when they no
 * longer fit); a general correction offers a rule and «Запомнить» makes an estimate lesson; photos go to the model; the chat is kept;
 * the old actions stay.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => {
  const a = await orig<typeof import("@/lib/auth")>();
  if (!box.s) throw new a.HttpError(401, "Нужно войти");
  return box.s;
} }));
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

type Change = { where: string; field: string; before: string | null; after: string | null };
type Proposal = { id: string; summary: string; changes: Change[]; totalBefore: number; totalAfter: number; rule: { text: string } | null; questions: string[]; rev: number; status: string; note: string | null };

const TWO = "кухня окно 2.98×2.494 тюль Yildiz 102 и портьеры MV 12, карниз; спальня окно 1.5×2.5 блэкаут Blek 24, карниз; монтаж";
const parsedTwo = () => ({ mode: "ai", runId: "rp", output: {
  clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: true, discountPercent: null, notes: "",
  positions: [
    { room: "Virtuve", productType: "curtains", windows: 1, widthM: 2.98, heightM: 2.494, corniceM: null, cornice: true, note: "", toCheck: [], extras: [],
      blocks: [{ kind: "tulle", fabric: "Yildiz 102", fold: null }, { kind: "curtain", fabric: "MV 12", fold: null }] },
    { room: "Guļamistaba", productType: "curtains", windows: 1, widthM: 1.5, heightM: 2.5, corniceM: null, cornice: true, note: "", toCheck: [], extras: [],
      blocks: [{ kind: "blackout", fabric: "Blek 24", fold: null }] },
  ],
} });

let list: typeof import("@/app/api/estimates/route");
let one: typeof import("@/app/api/estimates/[id]/route");
let images: typeof import("@/app/api/estimates/[id]/images/route");
let imageGet: typeof import("@/app/api/estimates/[id]/images/[imageId]/route");
let asst: typeof import("@/lib/estimates/assistant");
let dbm: typeof import("@/lib/db");

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  list = await import("@/app/api/estimates/route");
  one = await import("@/app/api/estimates/[id]/route");
  images = await import("@/app/api/estimates/[id]/images/route");
  imageGet = await import("@/app/api/estimates/[id]/images/[imageId]/route");
  asst = await import("@/lib/estimates/assistant");
  await (await import("@/lib/estimates/service")).ensureCatalogSeeded(true);
});
beforeEach(() => { box.s = sess(); ai.calls.length = 0; ai.by = { estimate_parser: () => parsedTwo() }; });

/** The assistant's answer (through the real output schema: its defaults, its op validation). */
const answer = (o: Record<string, unknown>) => () => ({ mode: "ai", runId: "ra", output: asst.AssistantOutput.parse(o) });
const assistantInputs = () => ai.calls.filter((c) => c.key === "estimate_assistant").map((c) => c.input as import("@/lib/estimates/assistant").AssistantInput);

async function create(text?: string) {
  const res = await list.POST(req("/api/estimates", "POST", text ? { text } : {}));
  expect(res.status).toBe(201);
  return (await res.json()).estimate as { id: string; rev: number; number: number; doc: import("@/lib/estimates/types").EstimateDoc; totalCents: number };
}
const get = async (id: string) => (await (await one.GET(req(`/api/estimates/${id}`), ctx(id))).json()).estimate as Awaited<ReturnType<typeof create>>;
async function ask(id: string, text: string, rev: number, imgs?: string[]) {
  const res = await one.POST(req(`/api/estimates/${id}`, "POST", { action: "assistant", text, rev, ...(imgs ? { images: imgs } : {}) }), ctx(id));
  const body = await res.json();
  return { status: res.status, body, proposal: body.proposal as Proposal };
}
async function apply(id: string, proposalId: string, rev: number, remember?: boolean) {
  const res = await one.POST(req(`/api/estimates/${id}`, "POST", { action: "assistant_apply", proposalId, rev, ...(remember ? { remember: true } : {}) }), ctx(id));
  return { status: res.status, body: await res.json() };
}
const find = (p: Proposal, where: RegExp, field: RegExp) => p.changes.filter((c) => where.test(c.where) && field.test(c.field));

describe("estimate assistant", () => {
  it("fills an empty estimate from a description: the proposal shows the new windows, nothing is saved until «Применить»", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "Заполню смету: кухня и спальня", description: TWO });
    const r = await ask(e.id, TWO, e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.proposal;
    expect(p).toMatchObject({ summary: "Заполню смету: кухня и спальня", status: "proposed", rev: e.rev, rule: null, questions: [] });
    expect(p.totalBefore).toBe(e.totalCents);
    expect(p.totalAfter).toBeGreaterThan(p.totalBefore);
    // the two windows are added (the untouched empty sheet position is not listed as removed)
    expect(find(p, /^Logs 1 · Virtuve/, /^позиция$/)[0]).toMatchObject({ before: null });
    expect(find(p, /^Logs 2 · Guļamistaba/, /^позиция$/)).toHaveLength(1);
    expect(find(p, /^Logs 1/, /^Tills · ткань$/)[0].after).toMatch(/^Yildiz 102 · /);
    expect(p.changes.some((c) => c.field === "позиция" && c.after === null)).toBe(false);
    // the description went through the same parser a typed description gets, the model saw the current (empty) estimate
    expect(ai.calls.map((c) => c.key)).toEqual(["estimate_assistant", "estimate_parser"]);
    const [inp] = assistantInputs();
    expect(inp.text).toBe(TWO);
    expect((inp.facts.estimate as { positions: unknown[] }).positions).toHaveLength(1);
    // nothing saved yet
    const still = await get(e.id);
    expect(still.rev).toBe(e.rev);
    expect(still.doc.positions).toHaveLength(1);
    const a = await apply(e.id, p.id, e.rev);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.reapplied).toBe(false);
    expect(a.body.estimate.doc.positions.map((x: { room: string }) => x.room)).toEqual(["Virtuve", "Guļamistaba"]);
    expect(a.body.estimate.totalCents).toBe(p.totalAfter);
    expect(a.body.proposal.status).toBe("applied");
    // learning: the filled estimate's draft is captured with its description (as «Смета из описания»)
    const { eq } = await import("drizzle-orm");
    const [row] = await dbm.db().select().from(dbm.schema.estimateLearning).where(eq(dbm.schema.estimateLearning.estimateId, e.id));
    expect(row.sourceText).toBe(TWO);
    // applied twice → 409
    expect((await apply(e.id, p.id, a.body.estimate.rev)).status).toBe(409);
  });

  it("without the model an empty estimate is still filled by the simple parser (the reason is shown)", async () => {
    const e = await create();
    ai.by = {};
    const r = await ask(e.id, "кухня окно 2.4×2.6, тюль Yildiz 102", e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.proposal.note).toMatch(/\S/);
    expect(r.proposal.note).not.toMatch(/claude|anthropic|gemini/i);
    expect(r.proposal.totalAfter).toBeGreaterThan(0);
    // a filled estimate without the model → 503 with the reason (nothing guessed)
    const a = await apply(e.id, r.proposal.id, e.rev);
    expect(a.status).toBe(200);
    const again = await ask(e.id, "убери монтаж", a.body.estimate.rev);
    expect(again.status).toBe(503);
    expect(again.body.error).toMatch(/вручную/);
  });

  let twoId = "";
  it("«высота первого окна 2.79»: Logs 1 · высота 2,494 → 2,79, the fabric and the sums recomputed like «Подобрать строки»", async () => {
    const e = await create(TWO);
    twoId = e.id;
    expect(e.doc.positions[0].height).toBe(2.494);
    ai.by.estimate_assistant = answer({ summary: "Высота окна 1 → 2.79 м", ops: [{ op: "setPosition", pos: 1, height: 2.79 }] });
    const r = await ask(e.id, "высота первого окна 2.79", e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.proposal;
    expect(find(p, /^Logs 1 · Virtuve$/, /^высота$/)).toEqual([{ where: "Logs 1 · Virtuve", field: "высота", before: "2,494", after: "2,79" }]);
    // MV is cut in drops by height: its fabric grows; the work too; the window's sum and the total follow
    const mv = find(p, /^Logs 1/, /^Aizkari · ткань$/)[0];
    expect(mv.before).toMatch(/^MV 12 · 10,776 × /);
    expect(mv.after).toMatch(/^MV 12 · 11,96 × /);
    expect(find(p, /^Logs 1/, /^Aizkari · пошив$/)).toHaveLength(1);
    expect(find(p, /^Logs 1/, /^сумма$/)).toHaveLength(1);
    expect(find(p, /^Logs 2/, /./)).toEqual([]);
    expect(p.totalAfter).toBeGreaterThan(p.totalBefore);
    expect(p.totalBefore).toBe(e.totalCents);
    // the model saw the estimate: positions with items and lines (formula, coefficients), never purchase prices
    const f = assistantInputs()[0].facts as { estimate: { positions: { pos: number; items: { item: number; type: string }[]; lines: { line: string; coef?: Record<string, number> }[] }[] } };
    expect(f.estimate.positions[0].items.map((x) => x.type)).toEqual(["curtain", "curtain", "cornice"]);
    expect(f.estimate.positions[0].lines.find((l) => l.line === "b2.fabric")!.coef).toMatchObject({ d: 0.2, n: 4 });
    expect(JSON.stringify(f)).not.toMatch(/"cost"/);
    const a = await apply(e.id, p.id, e.rev);
    expect(a.status).toBe(200);
    expect(a.body.estimate.doc.positions[0].height).toBe(2.79);
    expect(a.body.estimate.totalCents).toBe(p.totalAfter);
    expect(a.body.estimate.doc.positions[0].blocks[1].lines.fabric.qty).toBe(11.96);
  });

  it("a size the request never said is refused (the model is asked again)", async () => {
    const out = asst.AssistantOutput.parse({ ops: [{ op: "setPosition", pos: 1, height: 2.8 }], description: "окно 3.4×2.2" });
    const issues = asst.numberIssues(out, { facts: { estimate: { positions: [{ width: 2.98, height: 2.494 }] } }, untrusted: [{ source: "x", text: "высота первого окна 2.79" }] });
    expect(issues.join("\n")).toMatch(/height = 2.8/);
    expect(issues.join("\n")).toMatch(/3.4/);
    expect(asst.numberIssues(asst.AssistantOutput.parse({ ops: [{ op: "setPosition", pos: 1, height: 2.79 }, { op: "setLine", pos: 1, line: "b2.fabric", coef: { d: 0 } }] }),
      { facts: {}, untrusted: [{ source: "x", text: "высота первого окна 2.79, MV без запаса" }] })).toEqual([]);
    // a photo: the numbers come from the drawing
    expect(asst.numberIssues(out, { facts: {}, untrusted: [{ source: "x", text: "по эскизу" }], images: [Buffer.from("x")] })).toEqual([]);
  });

  it("«убери монтаж»: монтаж с монтажом → без монтажа, the total drops", async () => {
    const e = await get(twoId);
    ai.by.estimate_assistant = answer({ summary: "Без монтажа", ops: [{ op: "setMontage", mode: "without" }] });
    const r = await ask(e.id, "убери монтаж", e.rev);
    const p = r.proposal;
    expect(find(p, /^Смета$/, /^монтаж$/)).toEqual([{ where: "Смета", field: "монтаж", before: "с монтажом", after: "без монтажа" }]);
    expect(find(p, /^Logs 1/, /^монтаж$/)[0].after).toBe("0,00 €");
    expect(p.totalAfter).toBeLessThan(p.totalBefore);
    // dismissed: stays in the history, cannot be applied
    const d = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant_dismiss", proposalId: p.id }), ctx(e.id));
    const h = (await d.json()).history as { id: string; status: string; text: string; proposal: Proposal }[];
    expect(h.at(-1)).toMatchObject({ id: p.id, status: "dismissed", text: "убери монтаж" });
    expect((await apply(e.id, p.id, e.rev)).status).toBe(409);
    expect((await get(e.id)).doc.montageMode).toBe("with");
  });

  it("«добавь тюль Serim 28 во второе окно»: a tulle item in window 2, its lines and the window's sum", async () => {
    const e = await get(twoId);
    ai.by.estimate_assistant = answer({ summary: "Тюль Serim 28 во второе окно", ops: [{ op: "addItem", pos: 2, type: "curtain", set: { fabric: "Serim 28", role: "tulle" } }] });
    const r = await ask(e.id, "добавь тюль Serim 28 во второе окно", e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.proposal;
    const fab = find(p, /^Logs 2 · Guļamistaba$/, /^Tills · ткань$/);
    expect(fab).toHaveLength(1);
    expect(fab[0]).toMatchObject({ before: null });
    expect(fab[0].after).toMatch(/^Serim 28 · /);
    expect(find(p, /^Logs 2/, /^Tills · пошив$/)[0].before).toBeNull();
    expect(find(p, /^Logs 1/, /./)).toEqual([]);
    const a = await apply(e.id, p.id, e.rev);
    const pos2 = a.body.estimate.doc.positions[1];
    expect(pos2.blocks.map((b: { kind: string }) => b.kind)).toEqual(["blackout", "tulle"]);
    expect(pos2.blocks[1].lines.fabric.name).toBe("Serim 28");
  });

  it("a general correction offers a rule; «Применить» with «Запомнить для всех смет» makes an estimate lesson", async () => {
    const e = await get(twoId);
    const mvBefore = e.doc.positions[0].blocks[1].lines.fabric.qty;
    ai.by.estimate_assistant = answer({ summary: "MV без запаса на низ и верх", ops: [{ op: "setLine", pos: 1, line: "b2.fabric", coef: { d: 0 } }], rule: "Бархат MV считать без запаса на низ и верх (только высота × полотна)" });
    const r = await ask(e.id, "MV всегда считай без запаса", e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = r.proposal;
    expect(p.rule).toEqual({ text: "Бархат MV считать без запаса на низ и верх (только высота × полотна)" });
    const mv = find(p, /^Logs 1/, /^Aizkari · ткань$/)[0];
    expect(mv.after).toMatch(/^MV 12 · 11,16 × /);
    const a = await apply(e.id, p.id, e.rev, true);
    expect(a.status).toBe(200);
    expect(a.body.lessonId).toMatch(/^[0-9a-f-]{36}$/);
    const { eq } = await import("drizzle-orm");
    const [l] = await dbm.db().select().from(dbm.schema.designLessons).where(eq(dbm.schema.designLessons.id, a.body.lessonId));
    expect(l).toMatchObject({ area: "estimates", business: "homestory", status: "active", ownerDirect: true, rule: "Бархат MV считать без запаса на низ и верх (только высота × полотна)" });
    const fabric = a.body.estimate.doc.positions[0].blocks[1].lines.fabric;
    expect(fabric.qty).toBe(11.16);
    expect(fabric.qty).toBeLessThan(mvBefore!);
    expect(fabric.fx.o.d).toBe(0.2); // the edited coefficient remembers the suggested one (↺)
    // the next proposal's model input carries the lesson
    ai.by.estimate_assistant = answer({ summary: "ничего", questions: ["Какое окно?"] });
    const q = await ask(e.id, "поменяй ткань", a.body.estimate.rev);
    expect(q.proposal).toMatchObject({ changes: [], questions: ["Какое окно?"] });
    expect(q.proposal.totalAfter).toBe(q.proposal.totalBefore);
    expect((assistantInputs().at(-1)!.facts.learned_rules as string[])).toContain("Бархат MV считать без запаса на низ и верх (только высота × полотна)");
    // the chat history: oldest first, the request and the answer of each turn
    expect((assistantInputs().at(-1)!.facts.history as { request: string }[]).map((x) => x.request).slice(-2)).toEqual(["добавь тюль Serim 28 во второе окно", "MV всегда считай без запаса"]);
  });

  it("stale revision: the person's rev must be current; a proposal of an older rev re-runs on the current estimate, or 409 when it no longer fits", async () => {
    let e = await get(twoId);
    ai.by.estimate_assistant = answer({ summary: "Скидка 10 %", ops: [{ op: "setDiscount", percent: 10 }] });
    const r = await ask(e.id, "скидка 10%", e.rev);
    // the estimate is edited (autosave) after the proposal
    const doc = structuredClone(e.doc);
    doc.positions[0].room = "Kitchen";
    const saved = await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id));
    expect(saved.status).toBe(200);
    const rev2 = (await saved.json()).estimate.rev;
    // the client's own revision is old → 409 with the current row
    const old = await apply(e.id, r.proposal.id, e.rev);
    expect(old.status).toBe(409);
    expect(old.body.estimate.rev).toBe(rev2);
    const a = await apply(e.id, r.proposal.id, rev2);
    expect(a.status).toBe(200);
    expect(a.body.reapplied).toBe(true);
    expect(a.body.estimate.doc).toMatchObject({ discount: 10 });
    expect(a.body.estimate.doc.positions[0].room).toBe("Kitchen");
    // an edit of window 2, then window 2 is deleted by hand: the proposal no longer fits → 409, RU message, nothing saved
    e = await get(twoId);
    ai.by.estimate_assistant = answer({ summary: "Ширина окна 2 → 1.6", ops: [{ op: "setPosition", pos: 2, width: 1.6 }] });
    const r2 = await ask(e.id, "ширина второго окна 1.6", e.rev);
    expect(find(r2.proposal, /^Logs 2/, /^ширина$/)[0]).toMatchObject({ before: "1,5", after: "1,6" });
    const doc2 = structuredClone(e.doc);
    doc2.positions.splice(1, 1);
    const s2 = await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc: doc2, rev: e.rev }), ctx(e.id));
    const rev3 = (await s2.json()).estimate.rev;
    const bad = await apply(e.id, r2.proposal.id, rev3);
    expect(bad.status).toBe(409);
    expect(bad.body.error).toMatch(/больше не подходит/);
    expect((await get(e.id)).rev).toBe(rev3);
    // a request against a stale revision is refused too
    expect((await ask(e.id, "скидка 5%", e.rev)).status).toBe(409);
  });

  it("a position number the estimate does not have → the model is asked again; still wrong → 422", async () => {
    const e = await get(twoId);
    let n = 0;
    ai.by.estimate_assistant = () => { n++; return answer({ summary: "x", ops: [{ op: "setPosition", pos: n === 1 ? 7 : 1, height: 2.6 }] })(); };
    const r = await ask(e.id, "высота 2.6", e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(n).toBe(2);
    expect(assistantInputs().at(-1)!.repair).toMatch(/окна 7/);
    ai.by.estimate_assistant = answer({ summary: "x", ops: [{ op: "removeItem", pos: 1, item: 9 }] });
    expect((await ask(e.id, "убери", e.rev)).status).toBe(422);
  });

  it("photos: uploaded private and re-encoded, passed to the model with the request; another estimate's photo is refused", async () => {
    const e = await get(twoId);
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#fff" } }).png().toBuffer();
    const fd = new FormData();
    fd.append("file", new File([new Uint8Array(png)], "эскиз.png", { type: "image/png" }));
    const up = await images.POST(new Request(`http://x/api/estimates/${e.id}/images`, { method: "POST", body: fd }), ctx(e.id));
    expect(up.status).toBe(201);
    const img = (await up.json()).image as { id: string; name: string; width: number };
    expect(img).toMatchObject({ name: "эскиз.png", width: 64 });
    const { eq } = await import("drizzle-orm");
    const [asset] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, img.id));
    expect(asset).toMatchObject({ visibility: "private", dataClass: "C2", mime: "image/jpeg", tags: [`estimate:${e.id}`] });
    const got = await imageGet.GET(req(`/api/estimates/${e.id}/images/${img.id}`), { params: Promise.resolve({ id: e.id, imageId: img.id }) });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    // not an image → 422
    const fd2 = new FormData();
    fd2.append("file", new File(["hello"], "a.txt", { type: "text/plain" }));
    expect((await images.POST(new Request(`http://x/api/estimates/${e.id}/images`, { method: "POST", body: fd2 }), ctx(e.id))).status).toBe(422);

    ai.by.estimate_assistant = answer({ summary: "Окно с эскиза", description: "детская окно 1.2×1.4 тюль Yildiz 102" });
    ai.by.estimate_parser = () => ({ mode: "ai", runId: "rp2", output: { clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: null, discountPercent: null, notes: "", positions: [{ room: "Bērnu istaba", productType: "curtains", windows: 1, widthM: 1.2, heightM: 1.4, corniceM: null, cornice: false, note: "", toCheck: [], extras: [], blocks: [{ kind: "tulle", fabric: "Yildiz 102", fold: null }] }] } });
    const r = await ask(e.id, "добавь окно с эскиза", e.rev, [img.id]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(find(r.proposal, /^Logs \d · Bērnu istaba$/, /^позиция$/)).toHaveLength(1);
    const inp = assistantInputs().at(-1)!;
    expect(inp.images).toEqual([img.id]);
    // the agent's context: the photo goes inline (JPEG), HomeStory only
    const c = await asst.estimateAssistantAgent.context(null, inp);
    expect(c.images).toHaveLength(1);
    expect((await sharp(c.images![0]).metadata()).format).toBe("jpeg");
    expect(c).toMatchObject({ business: "homestory", facts: { photos: 1 } });
    const gw = await import("@/lib/ai/gateway");
    expect(gw.INLINE_IMAGE_AGENTS.has("estimate_assistant")).toBe(true);
    // another estimate's photo
    const other = await create();
    expect((await ask(other.id, "по эскизу", other.rev, [img.id])).status).toBe(422);
    expect((await imageGet.GET(req("/x"), { params: Promise.resolve({ id: other.id, imageId: img.id }) })).status).toBe(404);
  });

  it("history: the last messages with their proposals, oldest first; the old actions still work", async () => {
    const res = await one.POST(req(`/api/estimates/${twoId}`, "POST", { action: "assistant_history" }), ctx(twoId));
    const h = (await res.json()).history as { text: string; status: string; proposal: Proposal }[];
    expect(h.length).toBeGreaterThanOrEqual(6);
    expect(h[0].text).toBe("высота первого окна 2.79");
    expect(h[0]).toMatchObject({ status: "applied", proposal: { status: "applied" } });
    expect(h.map((x) => x.status)).toContain("dismissed");
    // «Смета из описания» (parse) and «Что не так?» (teach) for the bot and old clients
    const e = await get(twoId);
    const p = await one.POST(req(`/api/estimates/${twoId}`, "POST", { action: "parse", text: TWO, mode: "append", rev: e.rev }), ctx(twoId));
    expect(p.status).toBe(200);
    const e2 = (await p.json()).estimate;
    const tch = await one.POST(req(`/api/estimates/${twoId}`, "POST", { action: "teach", text: "карниз всегда по ширине окна", rev: e2.rev }), ctx(twoId));
    expect(tch.status).toBe(200);
  });

  it("copy a window of another estimate the request names («как в прошлой смете»)", async () => {
    const src = await get(twoId);
    const { eq } = await import("drizzle-orm");
    await dbm.db().update(dbm.schema.estimates).set({ clientName: "Ramona" }).where(eq(dbm.schema.estimates.id, twoId));
    const e = await create();
    ai.by.estimate_assistant = (input) => {
      const others = (input as { facts: { other_estimates?: { estimate: number }[] } }).facts.other_estimates ?? [];
      expect(others.map((o) => o.estimate)).toEqual([src.number]);
      return answer({ summary: "Окно как у Ramona", ops: [{ op: "copyPosition", estimate: src.number, pos: 2, replace: 1 }] })();
    };
    const r = await ask(e.id, "сделай как в прошлой смете Ramona спальню", e.rev);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(find(r.proposal, /^Logs 1 · Guļamistaba$/, /^позиция$/)).toHaveLength(1);
    const a = await apply(e.id, r.proposal.id, e.rev);
    expect(a.body.estimate.doc.positions).toHaveLength(1);
    expect(a.body.estimate.doc.positions[0].room).toBe("Guļamistaba");
    expect(a.body.estimate.doc.positions[0].id).not.toBe(src.doc.positions[1].id);
  });
});
