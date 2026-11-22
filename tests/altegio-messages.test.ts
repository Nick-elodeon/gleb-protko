/**
 * 0029: «Сообщения клиентам Polar шлёт: Altegio / панель». While Altegio is connected and sends (the default), the panel sends NO automatic
 * message about Altegio records and Altegio clients: imported future and past records + every reminder cron (legacy automations, engine sweeps,
 * engine rules) = 0 outgoing messages and 0 drafts «К отправке». In the mode «панель» the same crons work as before. A manual booking made in
 * the panel is not Altegio's: the panel reminds about it in both modes.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetEngineDb } from "./engine-setup";

useTestEnv();
for (const k of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID_POLAR", "WHATSAPP_PHONE_ID_HOMESTORY", "POSTMARK_TOKEN"]) delete process.env[k];
delete process.env.ENGINE_INLINE;
process.env.ALTEGIO_PARTNER_TOKEN = "env-partner-123456"; process.env.ALTEGIO_COMPANY_ID = "1359921";
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let E: typeof import("@/lib/engine");
let auto: typeof import("@/lib/crm/automations");
let rules: typeof import("@/lib/crm/rules");
let sync: typeof import("@/lib/sync");
let msg: typeof import("@/lib/altegio/messages");
let settings: typeof import("@/lib/settings");
const T = () => dbm.schema;
const H = 3600_000, D = 24 * H;
/** 12:00 UTC tomorrow: inside the sending window. */
const NOW = (() => { const d = new Date(Date.now() + D); d.setUTCHours(10, 0, 0, 0); return d; })();

const rec = (id: number, startsAt: Date, attendance: number, client: number, phone: string) => ({
  id, datetime: startsAt.toISOString(), create_date: new Date(NOW.getTime() - 30 * D).toISOString(), attendance,
  services: [{ id: 501, title: "Ледяная ванна", cost: 25 }], client: { id: client, name: `Klients ${client}`, phone, success_visits_count: 3 },
});

beforeAll(async () => {
  dbm = await import("@/lib/db");
  E = await import("@/lib/engine");
  auto = await import("@/lib/crm/automations");
  rules = await import("@/lib/crm/rules");
  sync = await import("@/lib/sync");
  msg = await import("@/lib/altegio/messages");
  settings = await import("@/lib/settings");
  (await import("@/lib/notify")).setDeliver(async () => undefined);
});
afterAll(async () => {
  rules.unregisterRules();
  await dbm.db().execute(sql`truncate automation_rules, automation_runs`);
  await dbm.closeDb();
});
beforeEach(async () => {
  await resetEngineDb();
  settings.clearSettingsCache();
  await auto.ensureDefaultAutomations();
  await E.ensureEngineRules();
  await dbm.db().update(T().automations).set({ enabled: true });
  await dbm.db().insert(T().users).values({ email: "owner@test", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" });
});

/** The historic import of Altegio records: a visit tomorrow, a visit today 4 hours ago, a regular who has not come for 35 days. */
async function importAltegio() {
  await sync.upsertAltegioRecord(rec(7101, new Date(NOW.getTime() + 23.5 * H), 0, 2001, "+37120010001"), { historic: true });
  await sync.upsertAltegioRecord(rec(7102, new Date(NOW.getTime() - 4 * H), 1, 2002, "+37120010002"), { historic: true });
  for (const [i, days] of [[7103, 35], [7104, 70]] as const) await sync.upsertAltegioRecord(rec(i, new Date(NOW.getTime() - days * D), 1, 2003, "+37120010003"), { historic: true });
  // the regular agreed to marketing (win-back needs it)
  await dbm.db().update(T().contacts).set({ consent: { whatsapp: new Date().toISOString() } }).where(isNotNull(T().contacts.altegioClientId));
  const ids = (await dbm.db().select({ id: T().contacts.id }).from(T().contacts).where(isNotNull(T().contacts.altegioClientId))).map((c) => c.id);
  expect(ids).toHaveLength(3);
  return ids;
}

/** Every cron that writes to Polar clients: the old automations, then the engine (its own sweeps and the rule sweeps) for every rule. */
async function runAllCrons(engine: boolean) {
  if (engine) for (const k of msg.ALTEGIO_OWNED_RULES) await E.setRuleEngine(k, true);
  await auto.runAutomations(NOW);
  for (const t of [NOW, new Date(NOW.getTime() + 60_000)]) {
    await E.runSweeps(t);
    await E.runRuleSweeps(t);
    await E.drainEngine({ now: t });
  }
}

/** What would reach the clients: sent messages and the drafts «К отправке» / scheduled sends. */
async function outgoing(contactIds: string[]) {
  const sent = await dbm.db().select({ id: T().messages.id }).from(T().messages)
    .innerJoin(T().conversations, eq(T().conversations.id, T().messages.conversationId))
    .where(and(eq(T().messages.direction, "out"), inArray(T().conversations.contactId, contactIds)));
  const drafts = await dbm.db().select({ id: T().tasks.id, ref: T().tasks.refKey }).from(T().tasks).where(and(isNotNull(T().tasks.draft), inArray(T().tasks.contactId, contactIds)));
  return { sent: sent.length, drafts: drafts.map((d) => d.ref) };
}

describe("Сообщения клиентам Polar шлёт Altegio (по умолчанию, пока подключение есть)", () => {
  it("по умолчанию «Altegio»; без подключения шлёт панель", async () => {
    expect(await msg.clientMessagesBy()).toBe("altegio");
    expect(await msg.altegioSendsClientMessages()).toBe(true);
    delete process.env.ALTEGIO_PARTNER_TOKEN; (await import("@/lib/env")).resetEnvCache();
    try { expect(await msg.altegioSendsClientMessages()).toBe(false); }
    finally { process.env.ALTEGIO_PARTNER_TOKEN = "env-partner-123456"; (await import("@/lib/env")).resetEnvCache(); }
  });

  for (const engine of [false, true]) {
    it(`${engine ? "движок" : "старые автоматизации"}: импорт + все кроны = 0 исходящих в режиме «Altegio»`, async () => {
      const ids = await importAltegio();
      await runAllCrons(engine);
      expect(await outgoing(ids)).toEqual({ sent: 0, drafts: [] });
    });

    it(`${engine ? "движок" : "старые автоматизации"}: в режиме «панель» те же кроны работают как раньше`, async () => {
      await msg.setClientMessagesBy("panel");
      const ids = await importAltegio();
      await runAllCrons(engine);
      const out = await outgoing(ids);
      expect(out.sent + out.drafts.length).toBeGreaterThan(0);
      expect(out.drafts.some((r) => r?.includes("reminder_24h") || r?.includes("booking_before"))).toBe(true);
    });
  }

  it("запись, сделанная в панели, остаётся за панелью и в режиме «Altegio»", async () => {
    await importAltegio();
    const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.altegioClientId, "2001"));
    await dbm.db().insert(T().bookings).values({ id: "m_panel_1", startsAt: new Date(NOW.getTime() + 22 * H), contactId: c.id, status: "booked", origin: "manual" });
    await runAllCrons(true);
    const drafts = (await outgoing([c.id])).drafts;
    expect(drafts).toContain("auto:reminder_24h:m_panel_1");
    expect(drafts.every((r) => r?.endsWith("m_panel_1"))).toBe(true);
  });

  it("сотрудник пишет клиенту Altegio вручную — можно", async () => {
    const [id] = await importAltegio();
    const svc = await import("@/lib/crm/service");
    const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.id, id));
    const conv = await svc.ensureConversation(c, "polar", "whatsapp");
    const r = await svc.sendMessage(conv!.id, "Добрый день!", { manual: true, authorId: null, actor: "Marta" });
    expect(r.message.delivery).toBe("manual_sent");
  });
});
