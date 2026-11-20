/**
 * П3 волна 2: `rule.level_change` отдельной карточкой после 10 «Да» подряд по одной функции (03-spec §4.3, §7.4).
 * Только по одной функции, без правок и комментариев; с внешним эффектом: только при включённом `ai.autonomy` (и режиме «Смело»);
 * необратимое и деньги не предлагаем никогда; «Да» на карточке ставит уровень 4; «Нет» не возвращается 30 дней.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let lc: typeof import("@/lib/decisions/level-change");
let loop: typeof import("@/lib/ai/loop");
let flags: typeof import("@/lib/auth/flags");
let verbs: typeof import("@/lib/approvals/verbs");
let ownerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ap = await import("@/lib/approvals");
  lc = await import("@/lib/decisions/level-change");
  loop = await import("@/lib/ai/loop");
  flags = await import("@/lib/auth/flags");
  verbs = await import("@/lib/approvals/verbs");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings restart identity cascade`);
  flags.clearFeatureFlagCache();
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  ownerId = u.id;
});

let seq = 0;
const yes = async (kind: string, over: { comment?: string; business?: "polar" | "homestory"; no?: boolean } = {}) => {
  const a = await dbm.db().transaction((tx) => ap.requestApproval(tx as never, { kind: kind as never, entity: null, title: `${kind} ${++seq}`, payload: {}, risk: "low", requestedBy: null, business: over.business ?? "homestory", dedupeKey: `${kind}:${seq}` }));
  await ap.decide({ userId: ownerId }, a.id, over.no ? "reject" : "approve", { comment: over.comment });
  return a.id;
};
const cards = async () => D().select().from(S().approvals).where(eq(S().approvals.kind, "rule.level_change"));
const levelOf = async (fn: string) => (await D().select().from(S().automationRules).where(eq(S().automationRules.key, `ai.${fn}`)))[0]?.level;

describe("карточка «Разрешить ИИ … без вашего Да?»", () => {
  it("девять «Да» — карточки нет, десятое — ровно одна, с названием процесса словами", async () => {
    for (let i = 0; i < 9; i++) await yes("content.plan");
    expect(await cards()).toHaveLength(0);
    await yes("content.plan");
    const [c] = await cards();
    expect(c).toMatchObject({ status: "pending", business: "homestory", payload: expect.objectContaining({ fn: "content.plan", toLevel: 4, name: "Контент-план" }) });
    expect(c.title).toBe("Разрешить ИИ «Контент-план» без вашего Да?");
    expect(c.title).not.toMatch(/content\.plan/);
    expect(c.checks[0].label).toBe("10 «Да» подряд без правок");
    await yes("content.plan"); // 11-е «Да» не плодит вторую карточку, пока первая ждёт
    expect(await cards()).toHaveLength(1);
  });

  it("правка, комментарий или «Нет» обрывают ряд", async () => {
    for (let i = 0; i < 6; i++) await yes("content.plan");
    await yes("content.plan", { comment: "но короче" });
    for (let i = 0; i < 9; i++) await yes("content.plan");
    expect(await cards()).toHaveLength(0); // после комментария набрано только 9
    await yes("content.plan");
    expect(await cards()).toHaveLength(1);
    await D().execute(sql`truncate ai_proposals, approvals restart identity cascade`);
    for (let i = 0; i < 5; i++) await yes("content.plan");
    await yes("content.plan", { no: true });
    for (let i = 0; i < 9; i++) await yes("content.plan");
    expect(await cards()).toHaveLength(0);
  });

  it("ряд считается по одной функции и одному бизнесу", async () => {
    for (let i = 0; i < 5; i++) { await yes("content.plan"); await yes("lab.hypotheses"); await yes("content.plan", { business: "polar" }); }
    expect(await cards()).toHaveLength(0);
  });

  it("«Да» на карточке ставит уровень 4; ниже уровень не менялся", async () => {
    for (let i = 0; i < 10; i++) await yes("content.plan");
    expect(await levelOf("content.plan")).toBeUndefined();
    const [c] = await cards();
    await ap.decide({ userId: ownerId }, c.id, "approve");
    expect(await levelOf("content.plan")).toBe(4);
    expect((await loop.tierFor("content.plan", "homestory")).tier).toBe(4);
    for (let i = 0; i < 12; i++) await yes("content.plan"); // уровень 4 уже стоит: больше не спрашиваем
    expect((await cards()).filter((x) => x.status === "pending")).toHaveLength(0);
  });

  it("«Нет» на карточке: 30 дней не возвращается, хотя «Да» продолжают идти", async () => {
    for (let i = 0; i < 10; i++) await yes("content.plan");
    const [c] = await cards();
    await ap.decide({ userId: ownerId }, c.id, "reject");
    for (let i = 0; i < 12; i++) await yes("content.plan");
    expect((await cards()).filter((x) => x.status === "pending")).toHaveLength(0);
    expect(await levelOf("content.plan")).toBeUndefined();
  });

  it("то, что нельзя вернуть, деньги и данные не предлагаются никогда", async () => {
    for (const k of ["post.publish", "quote.send", "month.close", "data.delete", "refund", "expense", "discount"]) {
      for (let i = 0; i < 10; i++) await yes(k);
    }
    expect(await cards()).toHaveLength(0);
    expect((await lc.levelAllowed("post.publish", "homestory"))).toMatchObject({ ok: false, reason: expect.stringMatching(/нельзя отменить/) });
    expect((await lc.levelAllowed("month.close", null)).ok).toBe(false);
  });

  it("реклама: у паузы нет исполнителя уровня 4 — не предлагаем даже в режиме «Смело» с ai.autonomy", async () => {
    for (let i = 0; i < 10; i++) await yes("ads.pause");
    expect(await cards()).toHaveLength(0);
    await flags.setFeatureFlag("ai.autonomy", true); flags.clearFeatureFlagCache();
    await loop.setAutonomyLimits({ preset: "bold" });
    expect(await lc.levelAllowed("ads.pause", "homestory")).toMatchObject({ ok: false, reason: expect.stringMatching(/пока не умеет/) });
    expect(await lc.levelChangeFor("ads.pause", "homestory")).toBeNull();
  });

  // Воспроизведение проверяющего (_review_level): виды вне FN_SPECS и деньги/сообщения/КП/счета/включение рекламы.
  for (const kind of ["message.send", "quote.draft", "ads.resume", "outbox.send", "invoice.send", "ads.budget", "campaign.send", "lab.hypotheses"]) {
    it(`«${kind}»: 10 «Да» подряд — карточки нет, уровень не ставится`, async () => {
      await flags.setFeatureFlag("ai.autonomy", true); flags.clearFeatureFlagCache();
      await loop.setAutonomyLimits({ preset: "bold" });
      for (let i = 0; i < 10; i++) await yes(kind);
      expect(await cards()).toHaveLength(0);
      expect((await lc.levelAllowed(kind, "homestory")).ok).toBe(false);
      expect(await levelOf(kind)).toBeUndefined();
    });
  }

  it("неизвестный вид — наружу и необратимо: уровень 4 не включается, даже если записан", async () => {
    expect(loop.fnSpec("invoice.send").effect).toBe("external_irreversible");
    expect(loop.fnSpec("something.new").effect).toBe("external_irreversible");
    expect(loop.fnSpec("content.lesson").effect).toBe("internal");
    await flags.setFeatureFlag("ai.autonomy", true); flags.clearFeatureFlagCache();
    await loop.setAutonomyLimits({ preset: "bold" });
    await (await import("@/lib/ai/loop/levels")).setFnLevel("invoice.send", "homestory", 4, ownerId);
    expect((await loop.tierFor("invoice.send", "homestory")).tier).toBe(3);
  });

  it("каждая функция, которую можно предложить, есть в FN_SPECS с исполнителем уровня 4", () => {
    const offered = Object.entries(loop.FN_SPECS).filter(([, s]) => s.selfDo).map(([k]) => k);
    expect(offered).toEqual(["content.plan"]);
  });

  it("карточка не входит в пакет «Одобрить безопасные» и называется по-человечески", async () => {
    for (let i = 0; i < 10; i++) await yes("content.plan");
    const [c] = await cards();
    const s = await (await import("@/lib/auth")).sessionFromUser((await D().select().from(S().users))[0]);
    expect(await ap.batchBlocker(c, s, await ap.getApprovalPolicy(), new Date(Date.now() + 3_600_000))).not.toBeNull();
    expect(verbs.verbsFor("rule.level_change", { name: "Контент-план" })).toMatchObject({ yes: "Разрешить ИИ «Контент-план» без вашего Да", type: "yesno" });
  });

  it("пункт ⋯ «Решать такое без меня»: то же предложение сразу, без счёта; для необратимого честный отказ", async () => {
    const id = await yes("content.plan");
    const r = await lc.requestLevelChangeNow(id);
    expect(r.ok).toBe(true);
    expect((await cards()).filter((x) => x.status === "pending")).toHaveLength(1);
    expect(await lc.requestLevelChangeNow(id)).toMatchObject({ ok: false, message: "Такой вопрос уже ждёт вас в ленте." });
    const q = await yes("quote.send"); // КП — деньги и клиент: никогда
    expect(await lc.requestLevelChangeNow(q)).toMatchObject({ ok: false, message: expect.stringMatching(/только по вашему «Да»/) });
    const p = await yes("post.publish");
    expect(await lc.requestLevelChangeNow(p)).toMatchObject({ ok: false, message: expect.stringMatching(/нельзя отменить/) });
  });

  it("пакетное «Да» тоже считается", async () => {
    for (let i = 0; i < 9; i++) await yes("content.plan");
    const a = await dbm.db().transaction((tx) => ap.requestApproval(tx as never, { kind: "content.plan", entity: null, title: "p", payload: {}, risk: "low", requestedBy: null, business: "homestory", dedupeKey: "batch1" }));
    await D().update(S().approvals).set({ createdAt: new Date(Date.now() - 20 * 60_000) }).where(eq(S().approvals.id, a.id));
    const b = await ap.decideBatch({ userId: ownerId }, [a.id]);
    expect(b.approved).toHaveLength(1);
    expect(await cards()).toHaveLength(1);
  });
});
