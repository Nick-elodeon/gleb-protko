/** M1-10: critical types (2, 3, 6, 7) ignore quiet hours and the mode; the others obey them; Profile switches (critical cannot be turned off). */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { fake, sent, resetTg, mkUser, linkChat } from "./helpers/tg";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db"); let tg: typeof import("@/lib/notify/telegram"); let send: typeof import("@/lib/marketing/notify/send");
let cat: typeof import("@/lib/marketing/notify/catalog"); let T: typeof import("@/lib/marketing/notify/templates");
const NIGHT = new Date("2026-11-18T22:30:00Z"); // 00:30 Riga
const NOON = new Date("2026-11-18T10:00:00Z");
const QUIET = { from: "22:00", to: "08:00" };

beforeAll(async () => { dbm = await import("@/lib/db"); tg = await import("@/lib/notify/telegram"); send = await import("@/lib/marketing/notify/send"); cat = await import("@/lib/marketing/notify/catalog"); T = await import("@/lib/marketing/notify/templates"); tg.setTelegramTransport(fake); });
afterAll(async () => { tg.setTelegramTransport(undefined); await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); resetTg(); });

describe("deliveryDecision for marketing kinds (pure)", () => {
  const u = (mode: string, quiet: typeof QUIET | null) => ({ notifyMode: mode, quietHours: quiet }) as never;
  it("critical: send at night, in «important» and in «hourly»", () => {
    for (const kind of ["mkt_alarm", "mkt_autopause", "mkt_connection", "mkt_killswitch"] as const) {
      expect(tg.deliveryDecision(u("instant", QUIET), kind, NIGHT)).toBe("send");
      expect(tg.deliveryDecision(u("important", QUIET), kind, NIGHT)).toBe("send");
      expect(tg.deliveryDecision(u("hourly", null), kind, NOON)).toBe("send");
    }
  });
  it("the others obey quiet hours and the mode", () => {
    expect(tg.deliveryDecision(u("instant", QUIET), "mkt_recommend", NIGHT)).toBe("defer");
    expect(tg.deliveryDecision(u("instant", QUIET), "mkt_recommend", NOON)).toBe("send");
    expect(tg.deliveryDecision(u("important", null), "mkt_recommend", NOON)).toBe("skip");
    expect(tg.deliveryDecision(u("hourly", null), "mkt_weekly", NOON)).toBe("defer");
  });
});

describe("sending (database)", () => {
  it("at night with quiet hours: a type-6 failure arrives at once, a type-4 recommendation waits", async () => {
    const owner = await mkUser("o@t.l", "owner", "owner", ["polar", "homestory"], { notifyMode: "important", quietHours: QUIET });
    await linkChat(owner.id, 1001);
    await send.sendConnectionFailure({ business: "polar", platform: "Meta", problem: "token_expiring", daysLeft: 6, now: NIGHT });
    expect(sent.filter((s) => s.chatId === "1001")).toHaveLength(1);
    const r = T.recommendations("polar", [{ title: "Что-то сделать" }])!;
    await send.sendMarketing({ ...r, business: "polar", now: NIGHT });
    expect(sent).toHaveLength(1); // held back by the mode («important») and by quiet hours
  });
  it("Profile: a type can be switched off, a critical one cannot", async () => {
    const owner = await mkUser("o@t.l", "owner", "owner", ["polar"]);
    await linkChat(owner.id, 1001);
    await cat.setPref(owner.id, "marketing.recommend", false);
    expect(await cat.prefEnabled(owner.id, "mkt_recommend")).toBe(false);
    const r = T.recommendations("polar", [{ title: "x" }])!;
    const res = await send.sendMarketing({ ...r, business: "polar", now: NOON });
    expect(res.created).toHaveLength(0);
    await expect(cat.setPref(owner.id, "marketing.alarm", false)).rejects.toMatchObject({ httpStatus: 422 });
    await expect(cat.setPref(owner.id, "marketing.nope", true)).rejects.toMatchObject({ httpStatus: 422 });
    const list = await cat.listPrefs(owner.id);
    expect(list.find((p) => p.type === "marketing.recommend")?.enabled).toBe(false);
    expect(list.filter((p) => p.critical).every((p) => p.enabled)).toBe(true);
  });
  it("recipients: the owner and a manager of the business, not a manager of the other one, not an inactive user", async () => {
    const o = await mkUser("o@t.l", "owner", "owner", ["polar", "homestory"]);
    const m = await mkUser("m@t.l", "manager", "manager", ["polar"]);
    await mkUser("h@t.l", "manager", "manager", ["homestory"]);
    await mkUser("x@t.l", "manager", "manager", ["polar"], { active: false });
    const ids = (await send.recipientsFor("polar", "mkt_recommend")).map((u) => u.id).sort();
    expect(ids).toEqual([o.id, m.id].sort());
  });
});
