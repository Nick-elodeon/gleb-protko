/** M1-10: dedupe. One daily message per user, one message per campaign per 30 minutes, the same dedupeKey once; ≤3 cards per business in the morning. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { fake, sent, resetTg, mkUser, linkChat } from "./helpers/tg";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db"); let tg: typeof import("@/lib/notify/telegram"); let send: typeof import("@/lib/marketing/notify/send"); let T: typeof import("@/lib/marketing/notify/templates");
const NOON = new Date("2026-11-18T10:00:00Z");
const min = (n: number) => new Date(NOON.getTime() + n * 60_000);

beforeAll(async () => { dbm = await import("@/lib/db"); tg = await import("@/lib/notify/telegram"); send = await import("@/lib/marketing/notify/send"); T = await import("@/lib/marketing/notify/templates"); tg.setTelegramTransport(fake); });
afterAll(async () => { tg.setTelegramTransport(undefined); await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); resetTg(); const o = await mkUser("o@t.l", "owner", "owner", ["polar"]); await linkChat(o.id, 1001); });

describe("campaign window", () => {
  it("alarms about the same campaign: one per 30 minutes; another campaign is not blocked; after 30 minutes again", async () => {
    const a = (c: string, t: Date) => send.sendMarketing({ ...T.alarm("polar", c, "потолок"), business: "polar", campaignKey: c, now: t });
    expect((await a("c1", NOON)).created).toHaveLength(1);
    expect((await a("c1", min(10))).created).toHaveLength(0);
    expect((await a("c1", min(10))).skipped[0].why).toBe("recent");
    expect((await a("c2", min(10))).created).toHaveLength(1);
    expect((await a("c1", min(31))).created).toHaveLength(1);
    expect(sent).toHaveLength(3);
  });
  it("a different type about the same campaign inside the window is held too (one message per campaign)", async () => {
    await send.sendMarketing({ ...T.alarm("polar", "c1", "потолок"), business: "polar", campaignKey: "c1", now: NOON });
    const r = await send.sendMarketing({ ...T.autopause("polar", "c1", "нет заявок"), business: "polar", campaignKey: "c1", now: min(5) });
    expect(r.created).toHaveLength(0);
  });
  it("the same dedupeKey is written once per user", async () => {
    const m = { ...T.attention("polar", "x"), business: "polar" as const, dedupeKey: "k1" };
    expect((await send.sendMarketing({ ...m, now: NOON })).created).toHaveLength(1);
    const again = await send.sendMarketing({ ...m, now: min(120) });
    expect(again.created).toHaveLength(0);
    expect(again.skipped[0].why).toBe("dedupe");
  });
});

describe("morning recommendations (type 4)", () => {
  it("five active cards → one message with three lines, and a second run the same day sends nothing", async () => {
    const { db, schema } = dbm;
    for (let i = 0; i < 5; i++) {
      await db().insert(schema.marketingCards).values({
        business: "polar", ruleKey: "G4", objectExternalId: `c${i}`, objectName: `Камп ${i}`, title: `Карточка ${i}`, observation: "x",
        evidence: { facts: [], sufficiency: "enough" } as never, proposal: { kind: "review", topic: "money", risk: "low", assumptions: [] } as never,
        priorityScore: 10 - i, dedupeKey: `d${i}`, shownOn: "2026-11-18", expiresAt: new Date(NOON.getTime() + 5 * 86_400_000),
      } as never);
    }
    const r = await send.sendDailyRecommendations("polar", NOON);
    expect(r.created).toHaveLength(1);
    const m = sent[0];
    expect(m.html.split("\n").filter((l) => /^\d\. /.test(l))).toHaveLength(3);
    expect(m.html).toContain("И ещё 2 в кабинете.");
    expect((await send.sendDailyRecommendations("polar", min(60))).created).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });
  it("no cards → no message", async () => {
    expect((await send.sendDailyRecommendations("polar", NOON)).created).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it("an SMM gets only creative cards, never money ones", async () => {
    const { db, schema } = dbm;
    const smm = await mkUser("s@t.l", "staff", "smm", ["polar"]); await linkChat(smm.id, 2001);
    const card = (key: string, topic: "money" | "creative", title: string) => ({
      business: "polar", ruleKey: "G4", objectExternalId: key, title, observation: "x", evidence: { facts: [], sufficiency: "enough" } as never,
      proposal: { kind: "review", topic, risk: "low", assumptions: [] } as never, dedupeKey: key, shownOn: "2026-11-18", expiresAt: new Date(NOON.getTime() + 86_400_000),
    });
    await db().insert(schema.marketingCards).values([card("m1", "money", "Деньги МММ"), card("k1", "creative", "Креатив ККК")] as never);
    await send.sendDailyRecommendations("polar", NOON);
    const smmMsgs = sent.filter((s) => s.chatId === "2001"), ownerMsgs = sent.filter((s) => s.chatId === "1001");
    expect(smmMsgs).toHaveLength(1);
    expect(smmMsgs[0].html).toContain("Креатив ККК");
    expect(smmMsgs[0].html).not.toContain("Деньги МММ");
    expect(ownerMsgs).toHaveLength(1);
    expect(ownerMsgs[0].html).toContain("Деньги МММ");
  });
  it("an SMM with only a money card gets nothing", async () => {
    const { db, schema } = dbm;
    const smm = await mkUser("s@t.l", "staff", "smm", ["polar"]); await linkChat(smm.id, 2001);
    await db().insert(schema.marketingCards).values({
      business: "polar", ruleKey: "G4", objectExternalId: "c1", title: "Деньги", observation: "x", evidence: { facts: [], sufficiency: "enough" } as never,
      proposal: { kind: "review", topic: "money", risk: "low", assumptions: [] } as never, dedupeKey: "m1", shownOn: "2026-11-18", expiresAt: new Date(NOON.getTime() + 86_400_000),
    } as never);
    await send.sendDailyRecommendations("polar", NOON);
    expect(sent.filter((s) => s.chatId === "2001")).toHaveLength(0);
    expect(sent.filter((s) => s.chatId === "1001")).toHaveLength(1);
  });
});
