/** M1-10: buttons under marketing messages. Re-check on press («Уже сделано: …»), authorisation by from.id in a private chat, dangerous actions never run from Telegram. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fake, sent, answers, cleared, resetTg, mkUser, linkChat, press } from "./helpers/tg";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db"); let tg: typeof import("@/lib/notify/telegram"); let send: typeof import("@/lib/marketing/notify/send"); let T: typeof import("@/lib/marketing/notify/templates");
const NOW = new Date();
let cardId: string; let ownerId: string;
const lastAnswer = () => answers[answers.length - 1]?.text;
const btns = () => sent[sent.length - 1].keyboard!.flat();
const notif = async () => (await dbm.db().select().from(dbm.schema.notifications))[0];

beforeAll(async () => { dbm = await import("@/lib/db"); tg = await import("@/lib/notify/telegram"); send = await import("@/lib/marketing/notify/send"); T = await import("@/lib/marketing/notify/templates"); tg.setTelegramTransport(fake); });
afterAll(async () => { tg.setTelegramTransport(undefined); await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); resetTg();
  const o = await mkUser("o@t.l", "owner", "owner", ["polar"]); ownerId = o.id; await linkChat(o.id, 1001);
  const [c] = await dbm.db().insert(dbm.schema.marketingCards).values({
    business: "polar", ruleKey: "G4", objectExternalId: "c1", objectName: "Камп", title: "Карточка", observation: "x", evidence: { facts: [], sufficiency: "enough" } as never,
    proposal: { kind: "review", topic: "money", risk: "low", assumptions: [] } as never, dedupeKey: "d1", shownOn: "2026-11-18", expiresAt: new Date(NOW.getTime() + 5 * 86_400_000),
  } as never).returning();
  cardId = c.id;
  await send.sendDailyRecommendations("polar", NOW);
});

describe("press on a live card", () => {
  it("«Отложить» snoozes the card and closes the notification", async () => {
    const n = await notif();
    const snooze = btns().find((b) => b.callback_data?.endsWith(`:${T.MK_SNOOZE}`))!;
    expect(snooze.callback_data).toBe(`n:${n.id}:${T.MK_SNOOZE}`);
    await press(1001, snooze.callback_data!);
    expect(lastAnswer()).toBe("Отложено на 3 дня");
    expect((await dbm.db().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, cardId)))[0].status).toBe("snoozed");
    expect((await notif()).resolvedAt).not.toBeNull();
    expect(cleared).toHaveLength(1);
  });
});

describe("stale press", () => {
  it("the card was already decided in the panel → «Уже сделано: …», nothing is changed", async () => {
    await dbm.db().update(dbm.schema.marketingCards).set({ status: "dismissed" }).where(eq(dbm.schema.marketingCards.id, cardId));
    const n = await notif();
    await press(1001, `n:${n.id}:${T.MK_SNOOZE}`);
    expect(lastAnswer()).toBe("Уже сделано: закрыто.");
    expect((await dbm.db().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, cardId)))[0].status).toBe("dismissed");
    expect(cleared).toHaveLength(1); // the stale buttons are removed
  });
  it("a second press on the same notification", async () => {
    const n = await notif();
    await press(1001, `n:${n.id}:${T.MK_SNOOZE}`);
    await press(1001, `n:${n.id}:${T.MK_SNOOZE}`);
    expect(lastAnswer()).toMatch(/^Уже сделано/);
  });
  it("the card disappeared → «Уже сделано: карточка больше не актуальна.»", async () => {
    await dbm.db().delete(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, cardId));
    await press(1001, `n:${(await notif()).id}:${T.MK_SEEN}`);
    expect(lastAnswer()).toBe("Уже сделано: карточка больше не актуальна.");
  });
});

describe("authorisation", () => {
  it("a press from another person (from.id ≠ chat) or from a group is refused", async () => {
    const n = await notif();
    await press(1001, `n:${n.id}:${T.MK_SEEN}`, { from: 9999 });
    expect(lastAnswer()).toMatch(/личном ч/);
    await press(1001, `n:${n.id}:${T.MK_SEEN}`, { type: "supergroup" });
    expect(lastAnswer()).toMatch(/личном ч/);
    expect((await notif()).resolvedAt).toBeNull();
  });
  it("another user's notification cannot be pressed from my chat", async () => {
    const m = await mkUser("m@t.l", "manager", "manager", ["polar"]); await linkChat(m.id, 2002);
    const n = await notif(); // the owner's
    await press(2002, `n:${n.id}:${T.MK_SEEN}`);
    expect(lastAnswer()).toBe("Уведомление не найдено.");
    expect((await notif()).resolvedAt).toBeNull();
  });
  it("an unlinked chat gets the hint", async () => {
    await press(5555, `n:${(await notif()).id}:${T.MK_SEEN}`);
    expect(lastAnswer()).toMatch(/Привяжите Telegram/);
  });
});

describe("step-up", () => {
  it("a dangerous action key in a callback is never executed from Telegram", async () => {
    await send.sendMarketing({ ...T.alarm("polar", "c9", "потолок"), business: "polar", campaignKey: "c9", now: NOW });
    const alarmMsg = sent[sent.length - 1];
    expect(alarmMsg.keyboard!.flat().some((b) => /:pause$/.test(b.callback_data ?? ""))).toBe(false); // the message carries no such button
    const n = (await dbm.db().select().from(dbm.schema.notifications)).find((x) => x.kind === "mkt_alarm")!;
    await press(1001, `n:${n.id}:pause`);
    expect(lastAnswer()).toMatch(/в панели/);
    expect((await dbm.db().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.id, n.id)))[0].resolvedAt).toBeNull();
  });
});
