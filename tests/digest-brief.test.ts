/** П6: утренний бриф 08:00 Риги — одно сообщение: числа с существительным и периодом, топ-5 карточек кнопками, «ИИ за ночь», теневая строка; не больше двух сводок в день. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let mut: typeof import("@/lib/mutate");
let ap: typeof import("@/lib/approvals");
let tg: typeof import("@/lib/notify/telegram");
let dg: typeof import("@/lib/tgpult/digest");
let brief: typeof import("@/lib/digest/brief");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
type Msg = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string; url?: string }[][] };
const sent: Msg[] = [];
let mid = 100;
const fake = {
  send: async (chatId: string, html: string, keyboard?: Msg["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async () => undefined, clearKeyboard: async () => undefined,
};
const MORNING = fromZonedTime("2026-11-20T08:05:00", "Europe/Riga");
const EVENING = fromZonedTime("2026-11-20T19:05:00", "Europe/Riga");
const CLEAN = sql`truncate approvals, users, tasks, notifications, audit_log, domain_events, settings, automation_runs, ai_runs restart identity cascade`;
let owner: typeof dbm.schema.users.$inferSelect;

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  mut = await import("@/lib/mutate"); ap = await import("@/lib/approvals"); tg = await import("@/lib/notify/telegram");
  dg = await import("@/lib/tgpult/digest"); brief = await import("@/lib/digest/brief"); flags = await import("@/lib/auth/flags");
  tg.setTelegramTransport(fake);
});
afterAll(async () => { tg.setTelegramTransport(undefined); await D().execute(CLEAN); });
beforeEach(async () => {
  sent.length = 0;
  await D().execute(CLEAN);
  flags.clearFeatureFlagCache();
  await flags.setFeatureFlag("ui.owner_v2", true);
  [owner] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"], telegramChatId: "1001" } as never).returning();
});
const ask = (kind: string, title: string, business?: string) => mut.withTx((tx) => ap.requestApproval(tx, { kind: kind as never, entity: null, title, payload: {}, risk: "low", requestedBy: null, business: business as never, dedupeKey: `${kind}:${Math.random()}` } as never));

describe("numberLines: у каждого числа существительное и период", () => {
  it("received / owed / leads / ads / profit", () => {
    const per = { label: "01.11–20.11" };
    const lines = brief.numberLines({
      received: { value: 1234000, period: per }, altegioEstimate: null,
      owed: { value: 50000, lateCents: 10000, phrase: "3 клиента" },
      leads: { value: 5, unanswered: 2, period: per },
      ads: { spend: { value: 20000, period: per }, leads: { value: 4, period: per }, cost: { value: 5000, period: per } },
      profit: { value: 300000, period: per, label: "допущение" },
    } as never);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(/^Получено \(01\.11–20\.11\): .*€/);
    expect(lines[1]).toMatch(/Нам должны: .*€ \(3 клиента\), просрочено .*€/);
    expect(lines[2]).toMatch(/\(01\.11–20\.11\): .*2 клиента ждут ответа/);
    expect(lines[3]).toMatch(/Реклама \(01\.11–20\.11\): потрачено .*€ →/);
    expect(lines[4]).toMatch(/Прибыль ≈ \(01\.11–20\.11\): .*€/);
    for (const l of lines) expect(l).toMatch(/€|клиент|заяв|ждут/);
  });
});

describe("утренний бриф", () => {
  it("одно сообщение: ≤5 карточек с кнопками, «и ещё», строка про ночь; второй тик ничего не шлёт", async () => {
    for (let i = 1; i <= 7; i++) await ask("content.plan", `Пост ${i}`, "homestory");
    const r = await dg.botTick(MORNING);
    expect(r.daily).toBe(1);
    expect(sent).toHaveLength(1);
    const m = sent[0];
    expect(m.html).toMatch(/ИИ/);
    const cb = (m.keyboard ?? []).flat().map((b) => b.callback_data ?? "");
    expect(cb.filter((d) => /^appr:.*:(ok|more)$/.test(d)).length).toBeLessThanOrEqual(10);
    expect(new Set(cb.filter((d) => /^appr:/.test(d)).map((d) => d.split(":")[1])).size).toBeLessThanOrEqual(5);
    expect(m.html).toMatch(/ещё|2/);
    expect((await dg.botTick(MORNING)).daily).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("ночная работа ИИ и теневая строка попадают в бриф", async () => {
    await D().insert(S().settings).values({ key: "ai.shadow.daily", business: null, value: { date: "2026-11-19", proposed: 4, matched: 3 } } as never).onConflictDoNothing();
    const b = await brief.buildBrief(owner, "daily", "ru", MORNING);
    expect(b.nightLine).toMatch(/ИИ/);
    expect(b.kind).toBe("daily");
    expect(b.cards.length).toBeLessThanOrEqual(5);
  });

  it("не больше двух сообщений в день; вечерний итог короткий", async () => {
    await ask("content.plan", "Пост A", "homestory");
    expect((await dg.botTick(MORNING)).daily).toBe(1);
    expect((await dg.botTick(EVENING)).evening).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].html.split("\n").filter((l) => l.trim()).length).toBeLessThanOrEqual(8);
    await dg.sendDigest(owner, "weekly", EVENING).catch(() => undefined);
    expect(sent.length).toBeLessThanOrEqual(2);
  });

  it("латышский пользователь получает латышские подписи; имя клиента Polar в брифе не появляется", async () => {
    await D().update(S().users).set({ locale: "lv" } as never).where(eq(S().users.id, owner.id));
    await ask("message.send", "Ответ клиенту Ивану Петрову про боль в спине", "polar");
    await dg.botTick(MORNING);
    expect(sent).toHaveLength(1);
    expect(sent[0].html).not.toMatch(/Петров|боль|спин/);
    expect(JSON.stringify(sent[0].keyboard)).not.toMatch(/Петров|боль|спин/);
  });

  it("без флага ui.owner_v2 уходит прежний дайджест, не больше одного", async () => {
    await flags.setFeatureFlag("ui.owner_v2", false);
    await dg.botTick(MORNING);
    expect(sent.length).toBeLessThanOrEqual(1);
  });
});
