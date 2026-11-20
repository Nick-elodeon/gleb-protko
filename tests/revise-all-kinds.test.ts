/**
 * Волна 3, ИИ: «версия 2» по комментарию для каждого вида карточки — либо новая версия, либо честный отказ с причиной.
 * Деньги и лимиты пересчитывает код; Polar: текст клиента в ИИ не уходит.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let rv: typeof import("@/lib/approvals/revise");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let auth: typeof import("@/lib/auth");
let mut: typeof import("@/lib/mutate");
let ownerId = "";
let managerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;
const TABLES = "ai_proposals, design_lessons, approvals, posts, assets, conversations, automation_rules, settings, quotes, orders, campaigns, messages";
const NOOP_FB = { kind: "one_off", rule_text: "", polarity: "do", area: "caption", topic: "content", agent_keys: [], fns: [], constraint: null };

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ap = await import("@/lib/approvals");
  rv = await import("@/lib/approvals/revise");
  client = await import("@/lib/ai/client");
  envm = await import("@/lib/env");
  auth = await import("@/lib/auth");
  mut = await import("@/lib/mutate");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test";
  envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql.raw(`truncate ${TABLES} restart identity cascade`));
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  const [m] = await D().insert(S().users).values({ email: "m@t.local", name: "Мария", passwordHash: "x", role: "manager", businesses: ["homestory"] } as never).returning();
  ownerId = u.id; managerId = m.id;
  client.setFixtureClient(null);
});

const row = async (id: string) => (await D().select().from(S().approvals).where(eq(S().approvals.id, id)))[0];
const sessOf = async (id: string) => auth.sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, id)))[0]);
/** Модель отвечает `first` на первый вызов, дальше — «разовая правка» (разбор комментария в правило). */
const model = (first: unknown) => { const f = fixture((_p, n) => (n === 1 ? first : NOOP_FB)); client.setFixtureClient(f.client); return f; };
const noModel = () => { const f = fixture(() => { throw new Error("model must not be called"); }); client.setFixtureClient(f.client); return f; };
const L = (price: number, qty = 1) => ({ title: "Шторы", qty, unit: "шт", price, });

async function quoteApproval(lines: { title: string; qty: number; unit: string; price: number }[], discountPercent = 0) {
  const [c] = await D().insert(S().contacts).values({ name: "Анна", businesses: ["homestory"] }).returning();
  const n = 7000 + Math.floor(Math.random() * 900_000);
  const [o] = await D().insert(S().orders).values({ number: n, kind: "sewing", contactId: c.id }).returning();
  const [q] = await D().insert(S().quotes).values({ orderId: o.id, number: `${n}-1`, lines, discountPercent: String(discountPercent), token: `t${Math.random()}`.slice(2) + "xxxxxxxxxxxxxxxxxxxxxx" }).returning();
  const gate = await ap.gateQuoteSend(await sessOf(managerId), q.id);
  return { q, id: gate!.id, gate: gate! };
}
const mk = (over: Record<string, unknown>) => mut.withTx((tx) => ap.requestApproval(tx, { kind: "test.x", entity: null, title: "карточка", payload: {}, risk: "low", requestedBy: null, ...over } as never)).then((r) => (r as { id: string }).id);
const quoteOut = (o: Record<string, unknown> = {}) => ({ remove_lines: [], set_qty: [], set_price_eur: [], add_items: [], discount_percent: null, discount_preset: null, target_total_eur: null, prepay_percent: null, changes: "Пересчитано", not_done: "", ...o });

describe("КП: версия 2 с пересчётом денег и лимитами", () => {
  it("скидка 50 % из комментария: сумму и вид считает код (КП → скидка)", async () => {
    const { q, id } = await quoteApproval([L(2500)]);
    expect((await row(id)).kind).toBe("quote.send");
    model(quoteOut({ discount_percent: 50 }));
    const r = await rv.reviseApproval({ userId: ownerId }, id, "сделай скидку 50%");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fresh = await row(r.newId);
    expect(fresh).toMatchObject({ status: "pending", kind: "discount" });
    expect(fresh.amountCents).toBe(125_000); // сумма из кода: 2500 € − 50 %, меньше порога КП, но скидка выше порога
    expect(Number((await D().select().from(S().quotes).where(eq(S().quotes.id, q.id)))[0].discountPercent)).toBe(50);
    expect((await row(id)).status).toBe("superseded");
  });

  it("число, которого нет в комментарии, и скидка за 100 % отклоняются; КП и карточка не тронуты", async () => {
    const { q, id } = await quoteApproval([L(2500)], 10);
    model(quoteOut({ discount_percent: 20 }));
    expect(await rv.reviseApproval({ userId: ownerId }, id, "скинь немного")).toMatchObject({ ok: false });
    model(quoteOut({ discount_percent: 150 }));
    expect(await rv.reviseApproval({ userId: ownerId }, id, "скидка 150%")).toMatchObject({ ok: false });
    expect(Number((await D().select().from(S().quotes).where(eq(S().quotes.id, q.id)))[0].discountPercent)).toBe(10);
    expect((await row(id)).status).toBe("pending");
  });

  it("«сделай 2000»: ИИ называет нужную сумму, скидку подбирает код; сумма выше порога — вид quote.send, риск высокий", async () => {
    const { id } = await quoteApproval([L(2500)]);
    model(quoteOut({ target_total_eur: 2000 }));
    const r = await rv.reviseApproval({ userId: ownerId }, id, "сделай 2000");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fresh = await row(r.newId);
    expect(fresh.kind).toBe("quote.send");
    expect(fresh.risk).toBe("high");
    expect(fresh.amountCents).toBeGreaterThan(150_000);
  });

  it("отправленное КП честно не переделывается, модель не вызывается", async () => {
    const { q, id } = await quoteApproval([L(2500)]);
    await D().update(S().quotes).set({ status: "sent" }).where(eq(S().quotes.id, q.id));
    const f = noModel();
    expect(await rv.reviseApproval({ userId: ownerId }, id, "скидка 5%")).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(0);
  });
});

describe("сообщения и Polar", () => {
  it("Polar без шаблона: честный отказ, модель не вызывалась", async () => {
    const id = await mk({ kind: "message.send", business: "polar", payload: { text: "Здравствуйте, Анна, ваш визит в среду" } });
    const f = noModel();
    const r = await rv.reviseApproval({ userId: ownerId }, id, "сделай теплее");
    expect(r).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(0);
    expect((await row(id)).status).toBe("pending");
  });

  it("Polar с шаблоном: версия 2, модель видит только шаблон, подстановки заполняет код", async () => {
    const id = await mk({ kind: "message.send", business: "polar", payload: { template: "Здравствуйте, {имя}! Ждём вас {дата}.", vars: { имя: "СЕКРЕТНОЕИМЯ", дата: "в среду" }, text: "Здравствуйте, СЕКРЕТНОЕИМЯ! Ждём вас в среду." } });
    const f = model({ text: "Добрый день, {имя}! Будем рады видеть вас {дата}.", changes: "Теплее" });
    const r = await rv.reviseApproval({ userId: ownerId }, id, "теплее");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(promptText(f.calls[0])).not.toContain("СЕКРЕТНОЕИМЯ");
    const fresh = await row(r.newId);
    expect((fresh.payload as { text: string }).text).toBe("Добрый день, СЕКРЕТНОЕИМЯ! Будем рады видеть вас в среду.");
  });

  it("кампания-черновик переписывается, отправленная — нет", async () => {
    const [c] = await D().insert(S().campaigns).values({ name: "Акция", channel: "email", segment: {}, text: "Скидка на шторы к осени", status: "draft", business: "homestory" } as never).returning();
    const id = await mk({ kind: "campaign.send", business: "homestory", entity: { type: "campaign", id: c.id }, payload: {} });
    model({ text: "Скидка на шторы к осени, пишите нам", changes: "Добавили призыв" });
    const r = await rv.reviseApproval({ userId: ownerId }, id, "добавь призыв");
    expect(r.ok).toBe(true);
    expect((await D().select().from(S().campaigns).where(eq(S().campaigns.id, c.id)))[0].text).toContain("пишите нам");
    await D().update(S().campaigns).set({ status: "sent" }).where(eq(S().campaigns.id, c.id));
    const id2 = await mk({ kind: "campaign.send", business: "homestory", entity: { type: "campaign", id: c.id }, payload: {} });
    const f = noModel();
    expect(await rv.reviseApproval({ userId: ownerId }, id2, "ещё короче")).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(0);
  });
});

describe("честные отказы там, где правка неосмысленна", () => {
  it.each([["outbox.send"], ["expense"], ["month.close"], ["rule.level_change"], ["ads.pause"]])("%s: нет версии 2, есть причина, модель не вызывается", async (kind) => {
    const id = await mk({ kind, business: "polar", payload: {} });
    const f = noModel();
    const r = await rv.reviseApproval({ userId: ownerId }, id, "поменяй что-нибудь");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message.length).toBeGreaterThan(10);
    expect(f.calls).toHaveLength(0);
    expect(rv.canRevise({ kind, business: "polar", payload: {} })).toBe(false);
    expect(rv.noReviseReason({ kind, business: "polar", payload: {} }).length).toBeGreaterThan(10);
  });

  it("реклама «Сделайте сами»: инструкцию переформулировать можно", async () => {
    const id = await mk({ kind: "ads.pause", business: "polar", summary: "Остановите кампанию в кабинете", payload: { selfDo: true } });
    model({ text: "Откройте кабинет и поставьте кампанию на паузу", changes: "Яснее" });
    const r = await rv.reviseApproval({ userId: ownerId }, id, "яснее");
    expect(r.ok).toBe(true);
    if (r.ok) expect((await row(r.newId)).summary).toContain("поставьте кампанию");
  });
});

describe("лимит 5 версий для каждого вида", () => {
  it.each([["post.publish"], ["campaign.send"], ["quote.send"]])("%s: после 5-й версии отказ too_many", async (kind) => {
    const id = await mk({ kind, business: "homestory", payload: {}, preview: { revision: { n: 5, was: { title: "a", text: "a" }, now: { title: "b", text: "b" }, comment: "c", changes: "d", from: "x" } } });
    const f = noModel();
    expect(await rv.reviseApproval({ userId: ownerId }, id, "ещё раз")).toMatchObject({ ok: false, code: "too_many" });
    expect(f.calls).toHaveLength(0);
  });
});
