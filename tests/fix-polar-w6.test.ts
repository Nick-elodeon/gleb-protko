/**
 * Исправления аудита w6 (Polar, деньги, «Сегодня»): один и тот же человек из формы Meta считается «новой заявкой» даже при старой карточке;
 * прошедший визит остаётся в «Сегодня» и помечен «не отмечен».
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let N: typeof import("@/lib/numbers");
let ov: typeof import("@/lib/overview");
const TODAY = "2026-11-20";
const POLAR = { biz: ["polar"] as ("polar" | "homestory")[], unassigned: false };
const at = (d: string, h = 10) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00+02:00`);

beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); ov = await import("@/lib/overview"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

describe("«Новые заявки»: форма Meta от старого клиента", () => {
  it("клиент заведён в сентябре, форма Meta пришла в ноябре: в ноябре это новая заявка, и счёт списка /ads совпадает", async () => {
    const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: "Старый клиент", businesses: ["polar"], createdAt: at("2026-09-01"), lastActivityAt: at("2026-09-01"), source: "altegio" as never }).returning();
    await dbm.db().insert(dbm.schema.deals).values({ business: "polar", contactId: c.id, title: "Первая сессия", stage: "new", source: "meta_lead" as never, createdAt: at("2026-11-18") });
    expect((await N.crmLeads(POLAR, N.resolveRange("mtd", TODAY, "today"))).value).toBe(1);
    // тот же человек не считается дважды, если и карточка новая
    const [n] = await dbm.db().insert(dbm.schema.contacts).values({ name: "Новый", businesses: ["polar"], createdAt: at("2026-11-10"), lastActivityAt: at("2026-11-10"), source: "meta_lead" as never }).returning();
    await dbm.db().insert(dbm.schema.deals).values({ business: "polar", contactId: n.id, title: "d", stage: "new", source: "meta_lead" as never, createdAt: at("2026-11-11") });
    expect((await N.crmLeads(POLAR, N.resolveRange("mtd", TODAY, "today"))).value).toBe(2);
  });
});

describe("«Сегодня»: прошедшие визиты", () => {
  it("визит сегодня утром со статусом «Записан» остаётся в расписании дня и помечен как не отмеченный", async () => {
    const now = new Date();
    const started = new Date(now.getTime() - 3 * 3600_000);
    const day = ov.dayBounds(now);
    const startsAt = started >= day.from ? started : new Date(day.from.getTime() + 60_000);
    if (startsAt >= now) return; // сразу после полуночи по Риге прошедших часов сегодня ещё нет
    const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: "Гость", businesses: ["polar"] }).returning();
    await dbm.db().insert(dbm.schema.bookings).values({ id: "m_past", startsAt, endsAt: new Date(startsAt.getTime() + 3600_000), serviceTitle: "Холодная купель", serviceKey: "cold", resourceKey: "cold", origin: "manual", status: "booked", contactId: c.id, guests: 1 } as never);
    const items = await ov.agenda(["polar"], now);
    const v = items.find((i) => i.kind === "visit");
    expect(v).toBeTruthy();
    expect(v!.unmarked).toBe(true);
  });
});
