/**
 * «Помощник сметы» × каталог жалюзи (owner 18.12, смета №439): the model sees the blind's catalog card (fields → variants, colours)
 * and the server-found candidates priced by the editor's own functions; «монтаж на раму Б» = the field «монтаж» → «B» without a
 * question; a colour said exactly («ivory») is taken from the catalog, a missing one asks with the catalog's colours as buttons;
 * a price the person says is applied as a hand price beside the catalog's. Model answers and the supplier's price are mocked.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import FIX from "./fixtures/suppliers/blinds-catalog.json";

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
/** The supplier's price, mocked (no supplier is ever called): 41.18 € purchase (→ 99.66 € sell for 0.708×1.828); every call recorded. */
const asked: { key: string; choices: Record<string, string>; w: number; h: number }[] = [];
vi.mock("@/lib/suppliers/price", async (orig) => ({ ...(await orig<typeof import("@/lib/suppliers/price")>()), price: vi.fn(async (_s: string, key: string, choices: Record<string, string>, w: number, h: number) => {
  asked.push({ key, choices, w, h });
  return { purchase: 4118, list: null, allowed: true, source: "snapshot", at: "2026-12-14T12:00:00.000Z", note: "noanswer", choices };
}) }));

const sess = () => ({ userId: "00000000-0000-4000-8000-000000000001", role: "owner", name: "Глеб", job: "manager", businesses: ["homestory", "polar"], flags: { finance: true, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const req = (url: string, method = "GET", body?: unknown) => new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const T439 = "Жалюзи плиссе, ткань simple charcoal.\n0.708×1.828";
const parsed = () => ({ mode: "ai", runId: "rp", output: {
  clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: null, discountPercent: null, notes: "",
  positions: [{ room: "Virtuve", productType: "curtains", windows: 1, widthM: 0.708, heightM: 1.828, corniceM: null, cornice: true, note: "", toCheck: [], romanTape: null,
    blocks: [{ kind: "curtain", fabric: "simple charcoal", fold: null, priceEur: null, rollWidthM: null }], extras: [{ name: "Жалюзи плиссе", variant: "", qty: 1, priceEur: null }] }],
} });

let list: typeof import("@/app/api/estimates/route");
let one: typeof import("@/app/api/estimates/[id]/route");
let asst: typeof import("@/lib/estimates/assistant");
let cat: typeof import("@/lib/estimates/assistant-catalog");

type Est = { id: string; rev: number; doc: { positions: { extras: { name: string; variant: string; price: number; supplier?: { choices: Record<string, string>; choiceText: string } | null }[] }[] } };
type Proposal = { id: string; summary: string; changes: { where: string; field: string; before: string | null; after: string | null }[]; questions: string[]; choices?: { question: string; options: string[] }[]; checks?: string[]; totalBefore: number; totalAfter: number };

const NEW_COLOURS = [{ id: 90001, text: "SONA SNB 002 cream" }, { id: 90002, text: "SONA SNB 003 ivory" }, { id: 90003, text: "SONA SNB 005 grey" }];

beforeAll(async () => {
  await resetDb();
  list = await import("@/app/api/estimates/route");
  one = await import("@/app/api/estimates/[id]/route");
  asst = await import("@/lib/estimates/assistant");
  cat = await import("@/lib/estimates/assistant-catalog");
  await (await import("@/lib/estimates/service")).ensureCatalogSeeded(true);
  await (await import("@/lib/suppliers/import")).importSnapshot(FIX as unknown as Record<string, unknown>);
  // the crawl's PV1 has the field «монтаж» A…G (белый) / G (черный) (as the real one); SONA SNB colours it has not
  const { db, schema } = await import("@/lib/db");
  const P = schema.supplierProducts;
  const [pv1] = await db().select().from(P).where(eq(P.key, "16-34-61-0"));
  const cfg = pv1.config as { fields: unknown[]; colors: Record<string, unknown[]> };
  cfg.colors["1218"] = [...(cfg.colors["1218"] ?? []), ...NEW_COLOURS];
  await db().update(P).set({ config: cfg as unknown as Record<string, unknown> }).where(eq(P.id, pv1.id));
});
beforeEach(() => { box.s = sess(); ai.calls.length = 0; asked.length = 0; ai.by = { estimate_parser: () => parsed() }; });

const answer = (o: Record<string, unknown>) => () => ({ mode: "ai", runId: "ra", output: asst.AssistantOutput.parse(o) });
const inputs = () => ai.calls.filter((c) => c.key === "estimate_assistant").map((c) => c.input as import("@/lib/estimates/assistant").AssistantInput);
async function create() {
  const res = await list.POST(req("/api/estimates", "POST", { text: T439 }));
  expect(res.status).toBe(201);
  const e = (await res.json()).estimate as Est;
  expect(e.doc.positions[0].extras[0].supplier).toBeTruthy();
  asked.length = 0;
  return e;
}
async function ask(e: Est, text: string) {
  const res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant", text, rev: e.rev }), ctx(e.id));
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body.proposal as Proposal;
}
async function apply(e: Est, p: Proposal) {
  const res = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "assistant_apply", proposalId: p.id, rev: e.rev }), ctx(e.id));
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body.estimate as Est;
}

describe("помощник сметы × каталог жалюзи", () => {
  it("«Монтаж на раму Б пересчитай» → поле «монтаж» = B без вопроса; карточка жалюзи видна модели; цена пересчитана у поставщика", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "Монтаж → B", ops: [{ op: "setBlindChoice", pos: 1, item: 1, field: "монтаж", value: "Б" }] });
    const p = await ask(e, "Монтаж на раму Б пересчитай");
    const facts = inputs()[0].facts as { blind_cards?: { pos: number; fields: { field: string; current: string | null; options: string[] }[] }[] };
    const f = facts.blind_cards?.[0].fields.find((x) => x.field === "монтаж");
    expect(f?.options).toEqual(["A", "B", "C", "D", "E", "F", "G (белый)", "G (черный)"]);
    expect(f?.current).toBe("A");
    expect(p.questions).toEqual([]);
    expect(p.choices).toBeUndefined();
    expect(p.changes.find((c) => /монтаж/.test(c.field))).toMatchObject({ before: "A", after: "B" });
    expect(asked.map((a) => a.choices["1106"])).toEqual(["1718"]); // the price asked again with the new variant
    const saved = await apply(e, p);
    expect(saved.doc.positions[0].extras[0].supplier?.choices["1106"]).toBe("1718");
    expect(saved.doc.positions[0].extras[0].price).toBe(9966);
  });

  it("«G» подходит двум вариантам (белый / чёрный) → не открытый вопрос, а кнопки из каталога; ничего не применяется", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "Монтаж G", ops: [{ op: "setBlindChoice", pos: 1, item: 1, field: "монтаж", value: "G" }] });
    const p = await ask(e, "монтаж G");
    expect(p.changes).toEqual([]);
    expect(p.choices).toEqual([{ question: expect.stringContaining("монтаж"), options: ["G (белый)", "G (черный)"] }]);
  });

  it("resolveChoice: Б → B, «в» не ломает поле, поле по варианту, неизвестное поле → список полей", async () => {
    const { productRow } = await import("@/lib/suppliers/catalog");
    const row = (await productRow("zaluzi", "16-34-61-0"))!;
    const hit = (f: string, v: string) => { const r = cat.resolveChoice(row, {}, f, v); return "hit" in r ? `${r.hit.fieldLabel}=${r.hit.optionText}` : `miss:${r.miss.kind}`; };
    expect(hit("монтаж", "Б")).toBe("монтаж=B");
    expect(hit("монтаж", "б")).toBe("монтаж=B");
    expect(hit("", "C")).toBe("монтаж=C");
    expect(hit("монт", "g белый")).toBe("монтаж=G (белый)");
    expect(hit("управление", "ручка тип B")).toBe("управление=ручка тип B");
    expect(hit("монтаж", "Z9")).toBe("miss:nooption");
  });

  it("«ткань SONA SNB ivory»: кандидаты из каталога с ценой из функции; цвет ivory (не cream) ставится setBlindChoice", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "Ткань → SNB ivory", ops: [{ op: "setBlindChoice", pos: 1, item: 1, field: "цвет", value: "SONA SNB ivory" }] });
    const p = await ask(e, "ткань SONA SNB ivory");
    const facts = inputs()[0].facts as { catalog_candidates?: { colour: string; sellEur: number | null; system: string; source?: string }[]; catalog_search?: unknown };
    const ivory = facts.catalog_candidates?.find((c) => /ivory/i.test(c.colour));
    expect(ivory).toMatchObject({ colour: "SONA SNB 003 ivory", sellEur: 99.66, source: "snapshot" });
    expect(p.choices).toBeUndefined();
    const saved = await apply(e, p);
    expect(saved.doc.positions[0].extras[0].supplier?.choiceText).toBe("SONA SNB 003 ivory");
    expect(saved.doc.positions[0].extras[0].variant).toContain("ivory");
    expect(saved.doc.positions[0].extras[0].variant).not.toContain("cream");
  });

  it("цвета нет в каталоге («lilac») → не подставлять похожий, спросить кнопками с реальными цветами ткани", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "Ткань", ops: [{ op: "setBlindChoice", pos: 1, item: 1, field: "цвет", value: "SONA SNB lilac" }] });
    const p = await ask(e, "ткань SONA SNB lilac");
    const facts = inputs()[0].facts as { catalog_search?: { not_in_catalog_words?: string[] }; catalog_candidates?: { without_word?: string }[] };
    expect(facts.catalog_search?.not_in_catalog_words).toContain("lilac");
    expect(facts.catalog_candidates?.some((c) => c.without_word === "lilac")).toBe(true);
    expect(p.changes).toEqual([]);
    expect(p.choices?.[0].options).toEqual(expect.arrayContaining(["SONA SNB 002 cream", "SONA SNB 003 ivory"]));
  });

  it("цену 106 € назвал человек → применяется как ручная, рядом цена каталога 99,66 € (обе в «Проверьте»)", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "Цена 106 €", ops: [{ op: "setItem", pos: 1, item: 1, set: { priceEur: 106 } }] });
    const p = await ask(e, "жалюзи цена 106");
    expect(p.checks?.join(" ")).toMatch(/106,00/);
    expect(p.checks?.join(" ")).toMatch(/99,66/);
    const saved = await apply(e, p);
    expect(saved.doc.positions[0].extras[0].price).toBe(10600);
  });

  it("лёгкий триггер: без слов о жалюзи и без жалюзи в смете кандидатов нет; карточки жалюзи сметы — всегда; кап по символам", async () => {
    const e = await create();
    ai.by.estimate_assistant = answer({ summary: "ничего", ops: [] });
    await ask(e, "клиент Иван, телефон 20000000");
    const f = inputs()[0].facts as { blind_cards?: unknown[]; catalog_candidates?: unknown[] };
    expect(f.blind_cards?.length).toBe(1);
    expect(f.catalog_candidates).toBeUndefined();
    const big = { blind_cards: [{ pos: 1, item: 1, fields: [{ field: "x", current: null, options: Array.from({ length: 14 }, (_, i) => "опция-" + "я".repeat(50) + i) }] }] };
    expect(JSON.stringify(cat.capFacts(big as never, 400)).length).toBeLessThan(JSON.stringify(big).length);
    expect(cat.mentionsBlinds("поменяй цвет ткани")).toBe(true);
    expect(cat.mentionsBlinds("клиент Иван")).toBe(false);
  });
});
