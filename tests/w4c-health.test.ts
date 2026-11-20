/**
 * 4C health questionnaire: deterministic result, encrypted «yes» only, nothing but the badge outside `waivers`, details only for
 * `health.details.read` + step-up with a `read_c3` audit row, 12-month retention (idempotent), processes 34–35 and the review task.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, like, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetW4c } from "./w4c-setup";

useTestEnv();
// S1: these tests are about other things; the owner there has no 2FA, so the legacy "no 2FA = passes" is asked for explicitly.
vi.mock("@/lib/auth/totp", async (orig) => { const m = await orig<typeof import("@/lib/auth/totp")>(); return { ...m, requireStepUp: (s: { userId: string }, o: Parameters<typeof m.requireStepUp>[1] = {}) => m.requireStepUp(s, { require2fa: false, ...o }) }; });
for (const k of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID_POLAR", "WHATSAPP_PHONE_ID_HOMESTORY", "POSTMARK_TOKEN"]) delete process.env[k];
delete process.env.ENGINE_INLINE;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => { jar.set(n, v); },
    delete: (n: string) => { jar.delete(n); },
  }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0" }),
}));

let dbm: typeof import("@/lib/db");
let H: typeof import("@/lib/health/service");
let ACC: typeof import("@/lib/health/access");
let TXT: typeof import("@/lib/health/waiver-text");
let ACT: typeof import("@/lib/health/actions");
let E: typeof import("@/lib/engine");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let TOTP: typeof import("@/lib/auth/totp");
let envm: typeof import("@/lib/env");
const T = () => dbm.schema;
const H1 = 3600_000, D = 24 * H1;
const NOW = (() => { const d = new Date(Date.now() + D); d.setUTCHours(10, 0, 0, 0); return d; })();
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, mgrHealth: U, mgrPlain: U, admin: U, smm: U;

let seq = 0;
async function contact(extra: Partial<typeof dbm.schema.contacts.$inferInsert> = {}) {
  seq++;
  const [c] = await dbm.db().insert(T().contacts).values({ name: `Anna ${seq}`, phone: `+3712200${String(seq).padStart(4, "0")}`, businesses: ["polar"], language: "ru", ...extra }).returning();
  return c;
}
const sign = (contactId: string, items: string[], over: Record<string, unknown> = {}) =>
  mut.withTx((tx) => H.signWaiver(tx, { contactId, items, signedName: "Anna Test", ipHash: "iphash", actor: { kind: "client_link", id: "l1" }, ...over } as never));
async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await dbm.db().insert(T().users).values({ email, name: email.split("@")[0], passwordHash: "x", role: "manager", job: "manager", ...over }).returning();
  return u;
}
async function signIn(u: U) {
  const { SignJWT } = await import("jose");
  jar.clear();
  jar.set("psa_session", await new SignJWT({ userId: u.id, role: u.role, name: u.name, pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(envm.env().AUTH_SECRET)));
}
const sess = (u: U) => auth.sessionFromUser(u);
const SECRET_WORDS = ["pacemaker", "epilepsy", "Кардиостимулятор", "Эпилепси"];

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetW4c();
  auth = await import("@/lib/auth");
  envm = await import("@/lib/env");
  TOTP = await import("@/lib/auth/totp");
  H = await import("@/lib/health/service");
  ACC = await import("@/lib/health/access");
  ACT = await import("@/lib/health/actions");
  TXT = await import("@/lib/health/waiver-text");
  E = await import("@/lib/engine");
  mut = await import("@/lib/mutate");
  (await import("@/lib/notify")).setDeliver(async () => undefined);
  await E.ensureEngineRules();
});
afterAll(async () => {
  await dbm.db().execute(sql`truncate automation_rules, automation_runs`);
  await dbm.closeDb();
});
beforeEach(async () => {
  await dbm.db().execute(sql`truncate waivers, consent_records, tasks, domain_events, audit_log, automation_runs, client_links, bookings, activities, users, user_totp, user_backup_codes, notifications, subscriptions restart identity cascade`);
  owner = await mkUser("owner@t.l", { role: "owner", job: "owner" });
  mgrHealth = await mkUser("mh@t.l", { canHealth: true });
  mgrPlain = await mkUser("mp@t.l");
  admin = await mkUser("admin@t.l", { job: "admin" });
  smm = await mkUser("smm@t.l", { role: "staff", job: "smm", businesses: ["homestory"] });
  jar.clear();
});

describe("waiver rules (deterministic)", () => {
  it("nothing → ok; any «yes» → needs_review; a stop item → blocked; unknown ids are ignored", () => {
    expect(TXT.evaluateWaiver([])).toBe("ok");
    expect(TXT.evaluateWaiver(["nonsense"])).toBe("ok");
    expect(TXT.evaluateWaiver(["pressure"])).toBe("needs_review");
    expect(TXT.evaluateWaiver(["pressure", "pacemaker"])).toBe("blocked");
    expect(TXT.WAIVER_VERSION).toMatch(/draft/);
    expect(TXT.WAIVER_DRAFT_NOTE).toMatch(/юристом/);
  });
});

describe("signing and storage", () => {
  it("all «no» → only the confirmation: no flagged items, consent health_data, event with the result only", async () => {
    const c = await contact();
    const { waiver, result } = await sign(c.id, []);
    expect(result).toBe("ok");
    expect(waiver.flaggedItems).toBeNull();
    expect(waiver.consentId).toBeTruthy();
    expect(await (await import("@/lib/consent")).hasConsent(c.id, "health_data")).toBe(true);
    const ev = await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "waiver.signed"));
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({ waiverId: waiver.id, result: "ok" });
    expect(waiver.validUntil >= new Date(Date.now() + 360 * D).toISOString().slice(0, 10)).toBe(true);
  });

  it("«yes» items are stored encrypted; the words appear nowhere else (audit, events, activity, tasks, consent journal)", async () => {
    const c = await contact();
    const { waiver, result } = await sign(c.id, ["pacemaker", "epilepsy"], { note: "принимаю лекарство" });
    expect(result).toBe("blocked");
    expect(waiver.flaggedItems).toBeTruthy();
    expect(waiver.flaggedItems).not.toMatch(/pacemaker|epilepsy/);
    expect(waiver.kid).toMatch(/^k1:/);
    await E.drainEngine({ now: new Date() });
    for (const table of ["audit_log", "domain_events", "activities", "tasks", "consent_records", "notifications", "contacts", "automation_runs"]) {
      const rows = (await dbm.db().execute(sql.raw(`select t::text as s from ${table} t`))) as unknown as { s: string }[];
      const all = rows.map((r) => r.s).join("\n");
      for (const w of [...SECRET_WORDS, "принимаю лекарство"]) expect(all, `${table} must not contain «${w}»`).not.toContain(w);
    }
  });

  it("badge: valid 12 months, expires, the owner's decision overrides the computed result", async () => {
    const c = await contact();
    expect((await H.healthBadge(c.id)).badge).toBe("none");
    const { waiver } = await sign(c.id, ["pressure"]);
    expect(await H.healthBadge(c.id)).toMatchObject({ badge: "review", expired: false });
    await dbm.db().update(T().waivers).set({ decision: "allowed" }).where(eq(T().waivers.id, waiver.id));
    expect((await H.healthBadge(c.id)).badge).toBe("ok");
    await dbm.db().update(T().waivers).set({ decision: "denied" }).where(eq(T().waivers.id, waiver.id));
    expect((await H.healthBadge(c.id)).badge).toBe("blocked");
    expect(await H.healthBadge(c.id, new Date(Date.now() + 400 * D))).toMatchObject({ badge: "none", expired: true });
  });
});

describe("who sees what", () => {
  it("badge: owner, manager, polar staff; not SMM / homestory-only staff", async () => {
    expect(ACC.canSeeBadge(await sess(owner))).toBe(true);
    expect(ACC.canSeeBadge(await sess(mgrPlain))).toBe(true);
    expect(ACC.canSeeBadge(await sess(admin))).toBe(true);
    expect(ACC.canSeeBadge(await sess(smm))).toBe(false);
  });

  it("details: owner and a manager with the health flag; nobody else — and a read leaves a read_c3 audit row", async () => {
    const c = await contact();
    const { waiver } = await sign(c.id, ["pacemaker"]);
    for (const u of [mgrPlain, admin, smm]) await expect(ACC.readWaiverDetails(await sess(u), waiver.id)).rejects.toMatchObject({ status: 403 });
    expect(await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "read_c3"))).toHaveLength(0);
    const d = await ACC.readWaiverDetails(await sess(owner), waiver.id);
    expect(d.items.map((i) => i.id)).toEqual(["pacemaker"]);
    expect(d.items[0].label).toMatch(/Кардиостимулятор/);
    await ACC.readWaiverDetails(await sess(mgrHealth), waiver.id);
    const logs = await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "read_c3"));
    expect(logs).toHaveLength(2);
    expect(logs.map((l) => l.actorId).sort()).toEqual([owner.id, mgrHealth.id].sort());
    expect(JSON.stringify(logs)).not.toMatch(/pacemaker|Кардио/);
  });

  it("step-up: with 2FA on, details need a fresh code; the action says stepUp and no audit row is written before it", async () => {
    const c = await contact();
    const { waiver } = await sign(c.id, ["epilepsy"]);
    const { secret } = await TOTP.startTwoFactorSetup(owner.id, owner.name);
    const past = new Date(Date.now() - 60_000);
    await TOTP.confirmTwoFactorSetup(owner.id, TOTP.totp(TOTP.base32Decode(secret), past.getTime()), past);
    await signIn(owner);
    const r1 = await ACT.showWaiverAction(waiver.id);
    expect(r1).toMatchObject({ ok: false, stepUp: true });
    expect(await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "read_c3"))).toHaveLength(0);
    await TOTP.requireStepUp(await sess(owner), { code: TOTP.totp(TOTP.base32Decode(secret), Date.now()) });
    const r2 = await ACT.showWaiverAction(waiver.id);
    expect(r2.ok).toBe(true);
    expect(await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "read_c3"))).toHaveLength(1);
  });

  it("decision: allowed → badge ok, the note is encrypted; denied → blocked; only with the right", async () => {
    const c = await contact();
    const { waiver } = await sign(c.id, ["pressure"]);
    await expect(ACC.decideWaiver(await sess(mgrPlain), waiver.id, "allowed", null)).rejects.toMatchObject({ status: 403 });
    await ACC.decideWaiver(await sess(owner), waiver.id, "allowed", "справка от врача есть");
    expect((await H.healthBadge(c.id)).badge).toBe("ok");
    const [w] = await dbm.db().select().from(T().waivers).where(eq(T().waivers.id, waiver.id));
    expect(w.reviewNoteEnc).toBeTruthy();
    expect(w.reviewNoteEnc).not.toContain("справка");
    expect((await ACC.readWaiverDetails(await sess(owner), waiver.id)).reviewNote).toBe("справка от врача есть");
    const aud = JSON.stringify(await dbm.db().select().from(T().auditLog));
    expect(aud).not.toContain("справка");
  });
});

describe("retention (12 months after the last visit)", () => {
  it("wipes details after 12 months from the last visit, keeps the fact, is idempotent", async () => {
    const early = new Date(Date.now() - 14 * 30 * D);
    const a = await contact(), b = await contact();
    const wa = (await sign(a.id, ["pressure"], { now: early })).waiver;
    const wb = (await sign(b.id, ["pressure"], { now: early })).waiver;
    // `a` came 5 months ago → not due; `b` never came again → due
    await dbm.db().insert(T().bookings).values({ id: "v1", startsAt: new Date(Date.now() - 5 * 30 * D), contactId: a.id, status: "attended", origin: "manual" });
    expect(await H.dueWaiverIds()).toEqual([wb.id]);
    expect(await H.purgeDueWaivers()).toEqual([wb.id]);
    expect(await H.purgeDueWaivers()).toEqual([]);
    const [pb] = await dbm.db().select().from(T().waivers).where(eq(T().waivers.id, wb.id));
    expect(pb).toMatchObject({ flaggedItems: null, signedName: null, ipHash: null, result: "needs_review" });
    expect(pb.purgedAt).toBeTruthy();
    const [pa] = await dbm.db().select().from(T().waivers).where(eq(T().waivers.id, wa.id));
    expect(pa.flaggedItems).toBeTruthy();
    expect(await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "delete"))).toHaveLength(1);
  });

  it("engine rule health.waiver_retention: one run, a second sweep does nothing", async () => {
    const c = await contact();
    await sign(c.id, ["pressure"], { now: new Date(Date.now() - 14 * 30 * D) });
    expect(await E.runRuleSweeps(new Date())).toBeGreaterThanOrEqual(1);
    const runs = () => dbm.db().select().from(T().automationRuns).where(eq(T().automationRuns.ruleKey, "health.waiver_retention"));
    expect(await runs()).toHaveLength(1);
    expect((await runs())[0].status).toBe("succeeded");
    await E.runRuleSweeps(new Date());
    expect(await runs()).toHaveLength(1);
  });
});

describe("processes 34–35 and the review task", () => {
  const booking = async (id: string, contactId: string, at: Date, status = "booked") =>
    dbm.db().insert(T().bookings).values({ id, startsAt: at, contactId, status, origin: "manual", serviceTitle: "Купель" });

  it("34: a booking without a valid waiver → /w link in an outbox draft, once; token only in the draft", async () => {
    const c = await contact({ consent: {} });
    await booking("m_a", c.id, new Date(NOW.getTime() + 2 * D));
    await E.runRuleSweeps(NOW);
    const [t] = await dbm.db().select().from(T().tasks).where(eq(T().tasks.refKey, "rule:waiver_request:m_a"));
    expect(t.kind).toBe("outbox");
    const m = /\/w\/([A-Za-z0-9_-]{43})/.exec(t.draft ?? "");
    expect(m).toBeTruthy();
    const token = m![1];
    const [l] = await dbm.db().select().from(T().clientLinks).where(eq(T().clientLinks.contactId, c.id));
    expect(l).toMatchObject({ purpose: "waiver", refType: "booking", refId: "m_a", business: "polar" });
    expect(l.expiresAt!.getTime()).toBeGreaterThan(NOW.getTime() + 2 * D);
    // the token is nowhere except the draft
    for (const table of ["audit_log", "domain_events", "client_links", "activities", "automation_runs", "notifications"]) {
      const rows = (await dbm.db().execute(sql.raw(`select t::text as s from ${table} t`))) as unknown as { s: string }[];
      expect(rows.map((r) => r.s).join("\n")).not.toContain(token);
    }
    await E.runRuleSweeps(NOW);
    expect(await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "rule:waiver_request:%"))).toHaveLength(1);
    expect(await dbm.db().select().from(T().clientLinks)).toHaveLength(1);
  });

  it("34: no hit with a valid waiver, for a cancelled booking, or beyond the window; a second booking reuses the live link", async () => {
    const withW = await contact(), cancelled = await contact(), far = await contact(), two = await contact();
    await sign(withW.id, []);
    await booking("m_b1", withW.id, new Date(NOW.getTime() + 2 * D));
    await booking("m_b2", cancelled.id, new Date(NOW.getTime() + 2 * D), "cancelled");
    await booking("m_b3", far.id, new Date(NOW.getTime() + 40 * D));
    await booking("m_b4", two.id, new Date(NOW.getTime() + 2 * D));
    await booking("m_b5", two.id, new Date(NOW.getTime() + 3 * D));
    await E.runRuleSweeps(NOW);
    const tasks = await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "rule:waiver_request:%"));
    expect(tasks.map((t) => t.refKey)).toEqual(["rule:waiver_request:m_b4"]);
    expect(await dbm.db().select().from(T().clientLinks)).toHaveLength(1);
  });

  it("35: 3 hours before the visit and still no waiver → a task for the admin (no link, no details); not when it exists", async () => {
    const c = await contact(), ok = await contact();
    await sign(ok.id, []);
    await booking("m_c1", c.id, new Date(NOW.getTime() + 2 * H1));
    await booking("m_c2", ok.id, new Date(NOW.getTime() + 2 * H1));
    await booking("m_c3", c.id, new Date(NOW.getTime() + 20 * H1)); // too early for the 3-hour task
    await E.runRuleSweeps(NOW);
    const tasks = await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "rule:waiver_onsite:%"));
    expect(tasks.map((t) => t.refKey)).toEqual(["rule:waiver_onsite:m_c1"]);
    expect(tasks[0]).toMatchObject({ assigneeId: admin.id, business: "polar", contactId: c.id });
    expect(tasks[0].title).toMatch(/Попросить заполнить анкету на месте/);
    expect(`${tasks[0].title} ${tasks[0].description}`).not.toMatch(/\/w\//);
    await E.runRuleSweeps(NOW);
    expect(await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "rule:waiver_onsite:%"))).toHaveLength(1);
  });

  it("review: needs_review / blocked → a task for the owner without details; all «no» → nothing", async () => {
    const a = await contact(), b = await contact(), c = await contact();
    await sign(a.id, ["pressure"]);
    await sign(b.id, ["pacemaker"]);
    await sign(c.id, []);
    await E.drainEngine({ now: new Date() });
    const tasks = await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "rule:waiver_review:%"));
    expect(tasks).toHaveLength(2);
    for (const t of tasks) {
      expect(t.assigneeId).toBe(owner.id);
      expect(`${t.title} ${t.description}`).not.toMatch(/pacemaker|pressure|давлен|кардиостим/i);
    }
    await E.drainEngine({ now: new Date() });
    expect(await dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, "rule:waiver_review:%"))).toHaveLength(2);
  });
});
