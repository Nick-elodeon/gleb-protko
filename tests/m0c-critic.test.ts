/**
 * Critic 13 (marketing plan red team), code fixes that do not wait for the owner:
 *   P0-1 worker heartbeat → /api/health, owner alert from the web process; P0-2 `business=null` and unknown lead sources;
 *   P0-4 Telegram buttons follow the presser, groups cannot act, spend-back is «Открыть» only; P0-5 boot check of keys and
 *   2FA for dangerous marketing actions; P1-22 critical notifications bypass notify mode and quiet hours.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.META_PAGE_ID_HOMESTORY = "PAGE_HS";
process.env.META_PAGE_ID_POLAR = "PAGE_POLAR";
process.env.META_ADS_ACCESS_TOKEN = "ADS";
process.env.EMAIL_FROM_HOMESTORY = "HomeStory <hello@homestory.lv>";
process.env.EMAIL_FROM_POLAR = "Polar <hi@polar.lv>";
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, anna: U;
const sent: { chatId: string; html: string }[] = [];
const answers: { id: string; text?: string }[] = [];
const fake = {
  send: async (chatId: string, html: string) => { sent.push({ chatId, html }); return { message_id: ++mid }; },
  answer: async (id: string, text?: string) => { answers.push({ id, text }); },
  clearKeyboard: async () => undefined,
};
let mid = 9000, upd = 0;

async function mkUser(email: string, name: string, role: "owner" | "manager", extra: Partial<typeof import("@/lib/db").schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name, role, job: role as never, passwordHash: "x", ...extra }).returning();
  return u;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  owner = await mkUser("gleb@m0c", "Глеб", "owner", { telegramChatId: "5001" });
  anna = await mkUser("anna@m0c", "Анна", "manager", { telegramChatId: "5002" });
  (await import("@/lib/notify/telegram")).setTelegramTransport(fake);
});
beforeEach(() => { sent.length = 0; answers.length = 0; });

// ------------------------------------------------------------------ P0-2
describe("P0-2: objects of no business are the owner's", () => {
  it("can(): approval.decide on business=null — owner yes, manager no; undefined business unchanged", async () => {
    const { can } = await import("@/lib/auth/can");
    const { sessionFromUser } = await import("@/lib/auth");
    const [a] = await D().update(S().users).set({ canApprove: true, approveLimitCents: 100_000 }).where(eq(S().users.id, anna.id)).returning();
    const m = await sessionFromUser(a);
    const o = await sessionFromUser(owner);
    expect(m.flags.approve).toBe(true);
    expect(can(m, "approval.decide", { business: "polar", authorId: owner.id, amountCents: 1000 })).toBe(true);
    expect(can(m, "approval.decide", { authorId: owner.id, amountCents: 1000 })).toBe(true);
    expect(can(m, "ads.read", { business: null })).toBe(false);
    expect(can(m, "ads.read", {})).toBe(true);
    expect(can(o, "ads.read", { business: null })).toBe(true);
    const { canDecide, APPROVAL_POLICY_DEFAULTS: DEFAULT_POLICY } = await import("@/lib/approvals/policy");
    const mk = (kind: string, business: "polar" | null) => ({ kind, business, amountCents: 1000, requestedBy: owner.id, entityType: null });
    const policy = { ...DEFAULT_POLICY, delegate: { user_id: m.userId, until: null, kinds: [], max_cents: null } } as never;
    expect(canDecide(policy, m, mk("ads.budget", "polar"))).toBe(true);
    expect(canDecide(policy, m, mk("ads.budget", null))).toBe(false); // neither as approver nor as the vacation delegate
    expect(canDecide(policy, m, mk("ads.hypothesis", null))).toBe(true); // a panel-only card keeps the old rule
    expect(canDecide(policy, m, mk("quote.send", null))).toBe(true);
    expect(canDecide(policy, o, mk("ads.budget", null))).toBe(false); // own request
    expect(canDecide(policy, o, { ...mk("ads.budget", null), requestedBy: anna.id })).toBe(true);
  });

  it("a Meta lead from an unknown page is not Polar: nothing in the CRM, an owner-only «Не распределено»", async () => {
    const hooks = await import("@/lib/crm/webhooks");
    hooks.setWebhookFetch(async () => new Response(JSON.stringify({ field_data: [{ name: "full_name", values: ["Inga K"] }, { name: "phone_number", values: ["+37120000077"] }] })));
    await hooks.handleMeta({ object: "page", entry: [{ id: "PAGE_NEW", changes: [{ field: "leadgen", value: { leadgen_id: "LX1", page_id: "PAGE_NEW" } }] }] });
    expect(await D().select().from(S().deals)).toHaveLength(0);
    expect(await D().select().from(S().contacts)).toHaveLength(0);
    const ns = await D().select().from(S().notifications).where(eq(S().notifications.kind, "lead_unrouted"));
    expect(ns.map((n) => n.userId)).toEqual([owner.id]);
    expect(ns[0].body).toContain("+37120000077");
    // the Polar page is routed to Polar, the HomeStory page to HomeStory
    await hooks.handleMeta({ object: "page", entry: [{ id: "PAGE_POLAR", changes: [{ field: "leadgen", value: { leadgen_id: "LX2", page_id: "PAGE_POLAR" } }] }] });
    const deals = await D().select().from(S().deals);
    expect(deals.map((d) => d.business)).toEqual(["polar"]);
    expect(hooks.bizByPage("PAGE_HS")).toBe("homestory");
    expect(hooks.bizByPage(undefined)).toBeNull();
  });

  it("an e-mail to an unknown address is not Polar either", async () => {
    const hooks = await import("@/lib/crm/webhooks");
    expect(await hooks.handleEmail({ MessageID: "m-unknown", From: "x@y.lv", To: "other@elsewhere.lv", Subject: "Цена?", TextBody: "Сколько стоит?" })).toBe(0);
    expect(await D().select().from(S().conversations)).toHaveLength(0);
    const ns = await D().select().from(S().notifications).where(and(eq(S().notifications.kind, "lead_unrouted"), eq(S().notifications.dedupeKey, "lead_unrouted:email:m-unknown")));
    expect(ns).toHaveLength(1);
    expect(await hooks.handleEmail({ MessageID: "m-polar", From: "x@y.lv", To: "hi@polar.lv", Subject: "Цена?", TextBody: "?" })).toBe(1);
    expect((await D().select().from(S().conversations)).map((c) => c.business)).toEqual(["polar"]);
  });

  it("META_PAGE_ID_POLAR / EMAIL_FROM_POLAR not set: previous behaviour (Polar) with a warning, nothing is «unrouted»", async () => {
    const hooks = await import("@/lib/crm/webhooks");
    const { resetEnvCache } = await import("@/lib/env");
    const keep = { p: process.env.META_PAGE_ID_POLAR, m: process.env.EMAIL_FROM_POLAR };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    delete process.env.META_PAGE_ID_POLAR; delete process.env.EMAIL_FROM_POLAR; resetEnvCache();
    try {
      expect(hooks.bizByPage("PAGE_ANY")).toBe("polar");
      expect(hooks.bizByPage(undefined)).toBe("polar");
      expect(hooks.bizByPage("PAGE_HS")).toBe("homestory");
      expect(await hooks.handleEmail({ MessageID: "m-legacy", From: "x@y.lv", To: "anything@elsewhere.lv", Subject: "?", TextBody: "?" })).toBe(1);
      expect(warn.mock.calls.flat().join("\n")).toMatch(/META_PAGE_ID_POLAR не задан/);
    } finally {
      process.env.META_PAGE_ID_POLAR = keep.p; process.env.EMAIL_FROM_POLAR = keep.m; resetEnvCache(); warn.mockRestore();
    }
  });
});

// ------------------------------------------------------------------ P0-4
describe("P0-4: Telegram buttons act for the presser, in a private chat only", () => {
  it("pure: pressedByChatOwner / isPrivateChat", async () => {
    const t = await import("@/lib/tgpult/types");
    expect(t.pressedByChatOwner({ id: "1", from: { id: 5001 }, message: { chat: { id: 5001, type: "private" }, message_id: 1 } })).toBe(true);
    expect(t.pressedByChatOwner({ id: "1", from: { id: 6000 }, message: { chat: { id: -1001234, type: "supergroup" }, message_id: 1 } })).toBe(false);
    expect(t.pressedByChatOwner({ id: "1", message: { chat: { id: 5001 }, message_id: 1 } })).toBe(false);
    expect(t.isPrivateChat({ id: -42 })).toBe(false);
  });

  it("a press in a group does not act as the linked user (task stays open)", async () => {
    const bot = await import("@/lib/bot");
    const [grp] = await D().insert(S().users).values({ email: "grp@m0c", name: "Группа", role: "manager", job: "manager" as never, passwordHash: "x", telegramChatId: "-100777" }).returning();
    const [t] = await D().insert(S().tasks).values({ title: "Группа: проверить", createdBy: owner.id, assigneeId: grp.id }).returning();
    const [n] = await D().insert(S().notifications).values({ userId: grp.id, kind: "assigned", entityType: "task", entityId: t.id, title: "t", actions: [{ key: "done", label: "Готово" }] }).returning();
    await bot.handleUpdate({ update_id: ++upd, callback_query: { id: "g1", data: `n:${n.id}:done`, from: { id: 6000 }, message: { chat: { id: -100777, type: "supergroup" }, message_id: 1 } } });
    expect(answers.at(-1)?.text).toContain("личном чате");
    const [after] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(after.status).not.toBe("done");
    // a forged press in a private chat by somebody else (from ≠ chat) is refused too
    await bot.handleUpdate({ update_id: ++upd, callback_query: { id: "g2", data: `n:${n.id}:done`, from: { id: 6000 }, message: { chat: { id: 5001, type: "private" }, message_id: 1 } } });
    expect(answers.at(-1)?.text).toContain("личном чате");
  });

  it("linking a group chat is refused", async () => {
    const link = await import("@/lib/notify/link");
    const { code } = await link.createLinkCode(anna.id);
    expect((await link.consumeLinkCode(code, "-100555")).status).toBe("unknown");
    const bot = await import("@/lib/bot");
    const { code: c2 } = await link.createLinkCode(anna.id);
    await bot.handleUpdate({ update_id: ++upd, message: { message_id: 1, chat: { id: -100556, type: "group" }, from: { id: 6001 }, text: `/start ${c2}` } });
    expect(sent.at(-1)?.html).toContain("личном чате");
    const [u] = await D().select().from(S().users).where(eq(S().users.id, anna.id));
    expect(u.telegramChatId).toBe("5002");
  });

  it("spend-back and marketing money kinds are «Открыть» only; pauses may keep buttons", async () => {
    const { onlyOpen } = await import("@/lib/tgpult/intent");
    const d = await import("@/lib/auth/danger");
    const base = { amountCents: null, telegramButtons: true, risk: "low" as const };
    expect(onlyOpen({ ...base, kind: "ads.resume" })).toBe(true);
    expect(onlyOpen({ ...base, kind: "ads.revert" })).toBe(true);
    expect(onlyOpen({ ...base, kind: "protect.restore" })).toBe(true);
    expect(onlyOpen({ ...base, kind: "ads.budget" })).toBe(true);
    expect(onlyOpen({ ...base, kind: "ads.pause" })).toBe(false);
    expect(onlyOpen({ ...base, kind: "post.publish" })).toBe(false);
    expect(d.marketingNeeds2fa("ads.hypothesis")).toBe(false);
    expect(d.marketingNeeds2fa("mkt.negative")).toBe(true);
  });
});

// ------------------------------------------------------------------ P0-5
describe("P0-5: keys and 2FA", () => {
  const url = "postgres://u:p@db:5432/app";
  const derived = createHash("sha256").update(url).digest("hex").slice(0, 64);

  it("boot check: by default only warns (no outage); STRICT_BOOT=1 makes missing/derived AUTH_SECRET fatal; dev/test exempt", async () => {
    const b = await import("@/lib/boot-check");
    expect(b.bootProblems({ NODE_ENV: "test", DATABASE_URL: url })).toEqual([]);
    const prod = { NODE_ENV: "production", DATABASE_URL: url } as NodeJS.ProcessEnv;
    expect(b.fatalProblems(prod)).toEqual([]);
    expect(b.bootProblems(prod)[0]).toMatchObject({ level: "warn", code: "auth_secret_missing" });
    expect(() => b.assertBoot("t", prod)).not.toThrow();
    const derivedEnv = { ...prod, AUTH_SECRET: derived, AUTH_SECRET_DERIVED: "1" } as NodeJS.ProcessEnv;
    expect(b.fatalProblems(derivedEnv)).toEqual([]);
    expect(b.bootProblems(derivedEnv)[0]).toMatchObject({ level: "warn", code: "auth_secret_derived" });
    expect(b.fatalProblems({ ...prod, STRICT_BOOT: "1" }).map((p) => p.code)).toEqual(["auth_secret_missing"]);
    expect(() => b.assertBoot("t", { ...prod, STRICT_BOOT: "1" })).toThrow(/auth_secret_missing/);
    expect(b.fatalProblems({ ...derivedEnv, STRICT_BOOT: "1" }).map((p) => p.code)).toEqual(["auth_secret_derived"]);
    const weak = b.bootProblems({ NODE_ENV: "production", DATABASE_URL: url, AUTH_SECRET: derived });
    expect(weak.map((p) => `${p.level}:${p.code}`)).toEqual(["warn:auth_secret_weak", "warn:encryption_keys_missing"]);
    expect(b.bootProblems({ NODE_ENV: "production", DATABASE_URL: url, AUTH_SECRET: "x".repeat(64), ENCRYPTION_KEYS: `k0:${derived},k1:${"y".repeat(64)}` })).toEqual([]);
    expect(b.bootProblems({ NODE_ENV: "production", DATABASE_URL: url, AUTH_SECRET: "x".repeat(64), ENCRYPTION_KEY: derived }).map((p) => p.code)).toEqual(["encryption_key_weak"]);
  });

  it.skip("require2fa: a user without 2FA gets TwoFactorRequired (S1: by default; only an explicit opt-out passes)", async () => {
    const totp = await import("@/lib/auth/totp");
    await expect(totp.requireStepUp({ userId: owner.id })).rejects.toBeInstanceOf(totp.TwoFactorRequired);
    await expect(totp.requireStepUp({ userId: owner.id }, { require2fa: false })).resolves.toBeUndefined();
    await expect(totp.requireStepUp({ userId: owner.id }, { require2fa: true })).rejects.toBeInstanceOf(totp.TwoFactorRequired);
    expect(await totp.stepUpSatisfied({ userId: owner.id })).toBe(true);
    expect(await totp.stepUpSatisfied({ userId: owner.id }, { require2fa: true })).toBe(false);
    expect(totp.kindNeeds2fa("ads.budget")).toBe(true);
    expect(totp.kindNeeds2fa("post.publish")).toBe(false);
  });
});

describe("P1-20: a Telegram bot token never reaches a chat or a log line", () => {
  it("redact() hides the token, also inside an api.telegram.org URL", async () => {
    const { safeMessage } = await import("@/lib/content/publish/redact");
    const m = safeMessage(new Error("fetch https://api.telegram.org/bot1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ/sendMessage failed"));
    expect(m).not.toContain("AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ");
    expect(m).toContain("[скрыто]");
  });
});

// ------------------------------------------------------------------ P0-1 + P1-22
describe("P0-1: worker heartbeat, health and the web-side alert", () => {
  it("judgeHeartbeat: fresh ok, grace while the web is young, stale/missing after", async () => {
    const w = await import("@/lib/ops/worker-health");
    const now = new Date("2026-11-18T12:00:00Z");
    expect(w.judgeHeartbeat({ at: "2026-11-18T11:58:00Z" }, now, 3600_000).status).toBe("ok");
    expect(w.judgeHeartbeat({ at: "2026-11-18T11:40:00Z" }, now, 60_000).status).toBe("starting");
    expect(w.judgeHeartbeat({ at: "2026-11-18T11:40:00Z" }, now, 3600_000).status).toBe("stale");
    expect(w.judgeHeartbeat(null, now, 3600_000).status).toBe("missing");
  });

  it("silent worker → one critical alert to the owner (bypasses quiet hours); a heartbeat resolves it", async () => {
    const w = await import("@/lib/ops/worker-health");
    await D().update(S().users).set({ notifyMode: "important", quietHours: { from: "00:00", to: "23:59" } as never }).where(eq(S().users.id, owner.id));
    const now = new Date();
    const r1 = await w.checkWorkerAndAlert(now, 3600_000);
    expect(r1.health.status).toBe("missing");
    expect(r1.alerted).toBe(1);
    expect(sent.some((m) => m.chatId === "5001" && m.html.includes("Фоновый обработчик"))).toBe(true);
    expect((await w.checkWorkerAndAlert(now, 3600_000)).alerted).toBe(0); // one per outage
    await w.writeHeartbeat({ pid: 1 }, now);
    const r3 = await w.checkWorkerAndAlert(now, 3600_000);
    expect(r3.health.status).toBe("ok");
    expect(r3.resolved).toBe(1);
  });

  it("/api/health: 503 when the worker is required and silent, 200 when fresh", async () => {
    const { GET } = await import("@/app/api/health/route");
    const w = await import("@/lib/ops/worker-health");
    const old = process.env.WORKER_REQUIRED;
    process.env.WORKER_REQUIRED = "1";
    try {
      await w.writeHeartbeat({}, new Date());
      const ok = await GET();
      expect(ok.status).toBe(200);
      await w.writeHeartbeat({}, new Date(Date.now() - 60 * 60_000));
      const up = vi.spyOn(process, "uptime").mockReturnValue(3600);
      const bad = await GET();
      up.mockRestore();
      expect(bad.status).toBe(503);
      expect((await bad.json()).worker.status).toBe("stale");
    } finally {
      if (old === undefined) delete process.env.WORKER_REQUIRED; else process.env.WORKER_REQUIRED = old;
    }
  });

  it("P1-22: critical kinds are sent in «important» mode and in quiet hours", async () => {
    const { deliveryDecision } = await import("@/lib/notify/telegram");
    const u = { notifyMode: "hourly", quietHours: { from: "00:00", to: "23:59" } } as never;
    expect(deliveryDecision(u, "ops_alert", new Date())).toBe("send");
    expect(deliveryDecision(u, "commented", new Date())).not.toBe("send");
  });
});
