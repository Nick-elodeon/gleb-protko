/**
 * 4C consents: journal + `contacts.consent` cache, STOP, the consent gate of the engine's message.send step
 * (marketing without consent never goes out, service messages do, the journal shows why).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetW4c } from "./w4c-setup";

useTestEnv();
for (const k of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID_POLAR", "WHATSAPP_PHONE_ID_HOMESTORY", "POSTMARK_TOKEN"]) delete process.env[k];
delete process.env.ENGINE_INLINE;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let C: typeof import("@/lib/consent");
let E: typeof import("@/lib/engine");
let A: typeof import("@/lib/engine/actions");
let mut: typeof import("@/lib/mutate");
const T = () => dbm.schema;
const H = 3600_000, D = 24 * H;
const NOW = (() => { const d = new Date(Date.now() + D); d.setUTCHours(10, 0, 0, 0); return d; })();
const actor = { kind: "user", id: "11111111-1111-4111-8111-111111111111" } as const;

let seq = 0;
async function contact(extra: Partial<typeof dbm.schema.contacts.$inferInsert> = {}) {
  seq++;
  const [c] = await dbm.db().insert(T().contacts).values({ name: `Klients ${seq}`, phone: `+3712100${String(seq).padStart(4, "0")}`, businesses: ["polar"], language: "ru", ...extra }).returning();
  return c;
}
const cacheOf = async (id: string) => (await dbm.db().select({ c: T().contacts.consent }).from(T().contacts).where(eq(T().contacts.id, id)))[0].c as Record<string, string>;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetW4c();
  C = await import("@/lib/consent");
  E = await import("@/lib/engine");
  A = await import("@/lib/engine/actions");
  mut = await import("@/lib/mutate");
  const notify = await import("@/lib/notify");
  notify.setDeliver(async () => undefined);
  const auto = await import("@/lib/crm/automations");
  await auto.ensureDefaultAutomations();
  await E.ensureEngineRules();
});
afterAll(async () => {
  await dbm.db().execute(sql`truncate automation_rules, automation_runs`);
  await dbm.closeDb();
});
beforeEach(async () => {
  await dbm.db().execute(sql`truncate consent_records, tasks, domain_events, audit_log, automation_runs, activities restart identity cascade`);
});

describe("consent journal and cache", () => {
  it("grant → journal row + cache; revoke → withdrawn row + cache cleared; same state twice writes nothing", async () => {
    const c = await contact();
    const g = await mut.withTx((tx) => C.grantConsent(tx, c.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", actor, evidence: { note: "сказала по телефону" } }));
    expect(g.changed).toBe(true);
    expect(Object.keys(await cacheOf(c.id))).toEqual(["whatsapp"]);
    expect(await C.hasConsent(c.id, "marketing_whatsapp")).toBe(true);
    expect((await mut.withTx((tx) => C.grantConsent(tx, c.id, { purpose: "marketing_whatsapp", source: "staff", actor }))).changed).toBe(false);
    await mut.withTx((tx) => C.revokeConsent(tx, c.id, { purpose: "marketing_whatsapp", source: "chat", actor }));
    expect(await cacheOf(c.id)).toEqual({});
    expect(await C.hasConsent(c.id, "marketing_whatsapp")).toBe(false);
    const rows = await dbm.db().select().from(T().consentRecords).where(eq(T().consentRecords.contactId, c.id));
    expect(rows.map((r) => r.status).sort()).toEqual(["granted", "withdrawn"]);
    const audit = await dbm.db().select().from(T().auditLog).where(and(eq(T().auditLog.entityType, "contact"), eq(T().auditLog.entityId, c.id)));
    expect(audit.length).toBe(2);
  });

  it("grant and revoke in one millisecond keep their order (latest row wins)", async () => {
    const c = await contact();
    await mut.withTx(async (tx) => {
      await C.grantConsent(tx, c.id, { purpose: "marketing_email", channel: "email", source: "form", actor });
      await C.revokeConsent(tx, c.id, { purpose: "marketing_email", source: "form", actor });
      await C.grantConsent(tx, c.id, { purpose: "marketing_email", channel: "email", source: "form", actor });
    });
    expect(await C.hasConsent(c.id, "marketing_email")).toBe(true);
    expect((await cacheOf(c.id)).email).toBeTruthy();
  });

  it("legacy cache (no journal row) counts; a cache edited away in the old form means «no» even if the journal says granted", async () => {
    const c = await contact({ consent: { whatsapp: new Date().toISOString() } });
    expect(await C.hasConsent(c.id, "marketing_whatsapp")).toBe(true);
    const ov = await C.consentOverview(c.id);
    expect(ov.rows.find((r) => r.purpose === "marketing_whatsapp")).toMatchObject({ status: "granted", legacy: true });
    await mut.withTx((tx) => C.grantConsent(tx, c.id, { purpose: "marketing_email", channel: "email", source: "form", actor }));
    await dbm.db().update(T().contacts).set({ consent: {} }).where(eq(T().contacts.id, c.id)); // the old editor un-ticked everything
    expect(await C.hasConsent(c.id, "marketing_email")).toBe(false);
  });

  it("STOP withdraws every marketing purpose (journal and legacy cache) and leaves non-marketing consents alone", async () => {
    const c = await contact({ consent: { sms: new Date().toISOString() } });
    await mut.withTx(async (tx) => {
      await C.grantConsent(tx, c.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "chat", actor });
      await C.grantConsent(tx, c.id, { purpose: "data_processing", channel: "web", source: "form", actor });
    });
    const n = await mut.withTx((tx) => C.revokeAllMarketing(tx, c.id, { source: "chat", actor }));
    expect(n).toBe(2);
    expect(await cacheOf(c.id)).toEqual({});
    expect(await C.hasConsent(c.id, "marketing_sms")).toBe(false);
    expect(await C.hasConsent(c.id, "data_processing")).toBe(true);
  });
});

describe("consent gate", () => {
  it("service passes without any consent; marketing needs the channel consent; the reason says why", async () => {
    const c = await contact();
    expect(await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: false })).toEqual({ ok: true });
    const none = await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: true });
    expect(none).toMatchObject({ ok: false, code: "no_consent" });
    expect((none as { reason: string }).reason).toMatch(/Нет согласия на рассылки \(WhatsApp\)/);
    await mut.withTx((tx) => C.grantConsent(tx, c.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", actor }));
    expect(await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: true })).toEqual({ ok: true });
    expect(await C.checkSend({ contactId: c.id, channel: "email", marketing: true })).toMatchObject({ ok: false, code: "no_consent" });
    await mut.withTx((tx) => C.revokeAllMarketing(tx, c.id, { source: "chat", actor }));
    const w = await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: true });
    expect(w).toMatchObject({ ok: false, code: "withdrawn" });
    expect(await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: false })).toEqual({ ok: true }); // STOP does not stop service messages
  });

  it("engine: polar.winback without consent → run skipped with the reason, no task, no message; with consent → the draft task", async () => {
    await E.setRuleEngine("polar.winback", true);
    const lastVisitAt = new Date(NOW.getTime() - 40 * D);
    const without = await contact({ visits: 3, lastVisitAt, consent: {} });
    const withC = await contact({ visits: 3, lastVisitAt, consent: {} });
    await mut.withTx((tx) => C.grantConsent(tx, withC.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", actor }));
    await E.runSweeps(NOW);
    await E.drainEngine({ now: NOW });
    const runs = await dbm.db().select().from(T().automationRuns).where(eq(T().automationRuns.ruleKey, "polar.winback"));
    const r0 = runs.find((r) => r.entityId === without.id)!;
    expect(r0.status).toBe("skipped");
    expect(r0.reason).toMatch(/Нет согласия на рассылки \(WhatsApp\)/);
    expect(JSON.stringify(r0.steps)).toContain("message.send");
    const r1 = runs.find((r) => r.entityId === withC.id)!;
    expect(r1.status).toBe("succeeded");
    const tasks = await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "auto:winback_30:%"));
    expect(tasks.map((t) => t.contactId)).toEqual([withC.id]);
    const msgs = await dbm.db().select({ n: sql<number>`count(*)::int` }).from(T().messages);
    expect(msgs[0].n).toBe(0);
  });

  it("sendDraftTask: a marketing draft of a client without consent is blocked and the task is cancelled; a service draft is not touched by the gate", async () => {
    const c = await contact();
    const [mk] = await dbm.db().insert(T().tasks).values({ title: "Возврат", refKey: `auto:winback_30:${c.id}:x`, contactId: c.id, draft: "Скидка!", kind: "outbox", channel: "whatsapp", business: "polar" }).returning();
    const [sv] = await dbm.db().insert(T().tasks).values({ title: "Напоминание", refKey: `auto:reminder_24h:${c.id}:x`, contactId: c.id, draft: "Ждём вас завтра", kind: "outbox", channel: "whatsapp", business: "polar" }).returning();
    const r1 = await A.sendDraftTask(mk, "polar");
    expect(r1).toMatchObject({ sent: false, blocked: true });
    expect(r1.reason).toMatch(/Нет согласия/);
    expect((await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, mk.id)))[0].status).toBe("cancelled");
    const r2 = await A.sendDraftTask(sv, "polar");
    expect(r2.blocked).toBeFalsy(); // not blocked by consent (the channel is just not connected in tests)
    expect((await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, sv.id)))[0].status).toBe("todo");
  });
});
