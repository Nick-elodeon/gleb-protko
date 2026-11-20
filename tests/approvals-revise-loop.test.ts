/**
 * П3 волна 2: комментарий к карточке → ИИ выдаёт «версию 2» (revise loop), видно «Было / Стало»; правило о деньгах, клиентах
 * или рекламе приходит строкой «Запомнить как правило: „…“? Да/Нет» в ТОЙ ЖЕ новой карточке (03-spec §4.3, §7.2).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let rv: typeof import("@/lib/approvals/revise");
let tf: typeof import("@/lib/decisions/today-feed");
let cm: typeof import("@/lib/decisions/card-model");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let ownerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;
const TABLES = "ai_proposals, design_lessons, approvals, posts, assets, conversations, automation_rules, settings";

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ap = await import("@/lib/approvals");
  rv = await import("@/lib/approvals/revise");
  tf = await import("@/lib/decisions/today-feed");
  cm = await import("@/lib/decisions/card-model");
  client = await import("@/lib/ai/client");
  envm = await import("@/lib/env");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test";
  envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql.raw(`truncate ${TABLES} restart identity cascade`));
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  ownerId = u.id;
  client.setFixtureClient(null);
});

const post = async (caption = "Новая сессия холода — запишитесь на 20 минут", business: "polar" | "homestory" = "homestory") => {
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: "x/y.jpg", mime: "image/jpeg" }).returning();
  const [p] = await D().insert(S().posts).values({ format: "post", language: "ru", caption, status: "ready", outputAssetIds: [a.id], business }).returning();
  const id = await ap.ensurePostApproval(p.id);
  return { p, id: id! };
};
const row = async (id: string) => (await D().select().from(S().approvals).where(eq(S().approvals.id, id)))[0];
const pendingOf = async () => D().select().from(S().approvals).where(eq(S().approvals.status, "pending"));

/** Первый вызов модели — переделка текста, второй — разбор комментария в правило. */
const model = (revise: unknown, feedback?: unknown) => client.setFixtureClient(fixture((_p, n) => (n === 1 ? revise : feedback ?? { kind: "one_off", rule_text: "", polarity: "do", area: "caption", topic: "content", agent_keys: [], fns: [], constraint: null })).client);

describe("версия 2 по комментарию", () => {
  it("post.publish: старая карточка закрыта, новая ждёт с «Было / Стало», подпись поста обновлена, срок сохранён", async () => {
    const { p, id } = await post();
    const old = await row(id);
    model({ text: "Новая сессия холода — запишитесь на 20 минут. Без лишних слов.", changes: "Убрали восклицания" });
    const r = await rv.reviseApproval({ userId: ownerId }, id, "Без восклицаний, короче");
    expect(r).toMatchObject({ ok: true, version: 2 });
    if (!r.ok) return;
    expect((await row(id)).status).toBe("superseded");
    const fresh = await row(r.newId);
    expect(fresh).toMatchObject({ status: "pending", kind: "post.publish", entityId: p.id });
    expect(fresh.expiresAt?.getTime()).toBe(old.expiresAt?.getTime());
    expect(fresh.aiRunId).toBeTruthy(); // источник «ИИ»
    expect((await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0].caption).toContain("Без лишних слов");
    expect(await pendingOf()).toHaveLength(1); // не две карточки одного поста
    const views = await ap.approvalViews(await (await import("@/lib/auth")).sessionFromUser((await D().select().from(S().users))[0]), [fresh]);
    const m = cm.toCardModel(views[0], { now: new Date(), caps: { adsWrite: false, messageChannel: false, instagram: { polar: true, homestory: true } } });
    expect(m.revision).toMatchObject({ n: 2, was: { text: "Новая сессия холода — запишитесь на 20 минут" }, now: { text: expect.stringContaining("Без лишних слов") }, comment: "Без восклицаний, короче", changes: "Убрали восклицания" });
    expect(views[0].stale).toBe(false); // отпечаток нового текста: «Да» не упрётся в «Устарело»
  });

  it("версия 3 считается от версии 2; после 5-й ИИ честно отказывает", async () => {
    const { id } = await post();
    let cur = id, n = 0;
    for (const t of ["Тест раз", "Тест два", "Тест три", "Тест четыре"]) {
      model({ text: t, changes: `правка ${++n}` });
      const r = await rv.reviseApproval({ userId: ownerId }, cur, `сделай «${t}»`);
      expect(r.ok).toBe(true);
      if (r.ok) { cur = r.newId; expect(r.version).toBe(n + 1); }
    }
    model({ text: "Тест пять", changes: "x" });
    expect(await rv.reviseApproval({ userId: ownerId }, cur, "ещё раз")).toMatchObject({ ok: false, code: "too_many" });
    expect((await row(cur)).status).toBe("pending");
  });

  it("комментарий → правило: о деньгах — строка «Запомнить как правило?» в новой карточке, правило пока не действует", async () => {
    const { id } = await post();
    model({ text: "Сессия холода — запишитесь", changes: "короче" }, { kind: "rule", rule_text: "Не называть цены в подписях", polarity: "dont", area: "caption", topic: "money", agent_keys: ["carousel_composer"], fns: ["post.publish"], constraint: null });
    const r = await rv.reviseApproval({ userId: ownerId }, id, "никогда не пиши цены в подписях");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const offers = await tf.ruleOffersFor([r.newId]);
    expect(offers.get(r.newId)?.text).toBe("Не называть цены в подписях");
    const [l] = await D().select().from(S().designLessons);
    expect(l.status).toBe("candidate");
    // «Да» включает, «Нет» убирает
    const loop = await import("@/lib/ai/loop");
    expect(await loop.activateLesson(l.id)).toBe(true);
    expect((await tf.ruleOffersFor([r.newId])).size).toBe(0);
  });

  it("вкус («короче») включается сразу и строки с вопросом нет", async () => {
    const { id } = await post();
    model({ text: "Сессия холода", changes: "короче" }, { kind: "preference", rule_text: "Подписи короткие", polarity: "do", area: "caption", topic: "content", agent_keys: ["carousel_composer"], fns: [], constraint: null });
    const r = await rv.reviseApproval({ userId: ownerId }, id, "короче");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((await tf.ruleOffersFor([r.newId])).size).toBe(0);
    expect((await D().select().from(S().designLessons))[0]).toMatchObject({ status: "active", ownerDirect: true });
  });

  it("ИИ выдумал число или ссылку: карточка и пост остаются как были", async () => {
    const { p, id } = await post();
    model({ text: "Сессия холода за 35 евро https://x.example", changes: "цена" });
    expect(await rv.reviseApproval({ userId: ownerId }, id, "добавь призыв")).toMatchObject({ ok: false, code: "bad_answer" });
    expect((await row(id)).status).toBe("pending");
    expect((await D().select().from(S().posts).where(eq(S().posts.id, p.id)))[0].caption).toContain("запишитесь на 20 минут");
    expect(await pendingOf()).toHaveLength(1);
  });

  it("число из комментария владельца разрешено", async () => {
    const { id } = await post();
    model({ text: "Сессия холода — всего 25 минут", changes: "время" });
    expect((await rv.reviseApproval({ userId: ownerId }, id, "напиши 25 минут")).ok).toBe(true);
  });

  it("без ИИ карточка остаётся как была, причина названа словами", async () => {
    const { id } = await post();
    process.env.ANTHROPIC_API_KEY = ""; envm.resetEnvCache(); client.setFixtureClient(null);
    const r = await rv.reviseApproval({ userId: ownerId }, id, "короче");
    expect(r).toMatchObject({ ok: false, code: "ai_unavailable" });
    expect(r.message).toMatch(/осталась как была/);
    expect((await row(id)).status).toBe("pending");
    expect(await D().select().from(S().aiProposals)).toHaveLength(0); // комментарий не записан как «учтённый»
  });

  it("виды без текста (КП, реклама) ИИ не переделывает: not_supported; ответ клиенту Polar не уходит в ИИ", async () => {
    const q = await D().insert(S().approvals).values({ kind: "quote.send", title: "КП", payload: {}, risk: "high" } as never).returning();
    expect(await rv.reviseApproval({ userId: ownerId }, q[0].id, "дешевле")).toMatchObject({ ok: false, code: "not_supported" });
    const [conv] = await D().insert(S().contacts).values({ name: "Клиент", businesses: ["polar"] } as never).returning();
    const m = await D().insert(S().approvals).values({ kind: "message.send", business: "polar", entityType: "conversation", entityId: conv.id, title: "Ответ", payload: { text: "Здравствуйте" }, risk: "medium" } as never).returning();
    const calls = fixture(() => ({ text: "x", changes: "x" }));
    client.setFixtureClient(calls.client);
    expect(await rv.reviseApproval({ userId: ownerId }, m[0].id, "теплее")).toMatchObject({ ok: false, code: "not_supported" });
    expect(calls.calls).toHaveLength(0);
    expect(rv.canRevise({ kind: "message.send", business: "polar" })).toBe(false);
    expect(rv.canRevise({ kind: "message.send", business: "homestory" })).toBe(true);
  });

  it("комментарий про здоровье в ИИ не уходит", async () => {
    const { id } = await post("Сессия холода для тех, у кого болит спина");
    const calls = fixture(() => ({ text: "x", changes: "x" }));
    client.setFixtureClient(calls.client);
    expect(await rv.reviseApproval({ userId: ownerId }, id, "укажи, что помогает при диабете")).toMatchObject({ ok: false, code: "not_supported" });
    expect(calls.calls).toHaveLength(0);
  });

  it("решённую карточку переделать нельзя", async () => {
    const { id } = await post();
    await ap.decide({ userId: ownerId }, id, "reject");
    await expect(rv.reviseApproval({ userId: ownerId }, id, "короче")).rejects.toThrow(/не ждёт решения/);
  });
});

describe("validateRevision", () => {
  const out = (text: string) => ({ text, changes: "" });
  it("новое число, новая ссылка и тот же текст — замечания; чужого нет — чисто", () => {
    expect(rv.validateRevision(out("Цена 50 €"), "Цена 40 €", "короче")).toHaveLength(1);
    expect(rv.validateRevision(out("Цена 40 € www.a.lv"), "Цена 40 €", "короче").length).toBeGreaterThan(0);
    expect(rv.validateRevision(out("Цена 40 €"), "Цена 40 €", "короче")).toEqual(["Текст не изменился"]);
    expect(rv.validateRevision(out("Всего 40 €"), "Цена 40 €", "короче")).toEqual([]);
  });
});
