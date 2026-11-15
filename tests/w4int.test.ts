/**
 * Wave 4 integration: consents always through the journal (contact API, CSV import, STOP), the rating request is a service
 * message, the red questionnaire blocks «Пришёл» until a logged confirmation, client-link tokens leave closed drafts,
 * readable history lines for consent and feedback.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetW4c } from "./w4c-setup";

useTestEnv();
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
let C: typeof import("@/lib/consent");
let H: typeof import("@/lib/health/service");
let G: typeof import("@/lib/health/guard");
let BK: typeof import("@/lib/crm/bookings");
let AR: typeof import("@/lib/today/arrive");
let TK: typeof import("@/lib/crm/tasks");
let CRM: typeof import("@/lib/crm/service");
let IMP: typeof import("@/lib/crm/import");
let FMT: typeof import("@/lib/activity/format");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let envm: typeof import("@/lib/env");
const T = () => dbm.schema;
const D = 24 * 3600_000;
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, mgr: U, admin: U;

let seq = 0;
async function contact(extra: Partial<typeof dbm.schema.contacts.$inferInsert> = {}) {
  seq++;
  const [c] = await dbm.db().insert(T().contacts).values({ name: `Klients ${seq}`, phone: `+3712300${String(seq).padStart(4, "0")}`, businesses: ["polar"], language: "ru", ...extra }).returning();
  return c;
}
async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await dbm.db().insert(T().users).values({ email, name: email.split("@")[0], passwordHash: "x", role: "manager", job: "manager", ...over }).returning();
  return u;
}
async function signIn(u: U) {
  const { SignJWT } = await import("jose");
  jar.clear();
  jar.set("psa_session", await new SignJWT({ userId: u.id, role: u.role, name: u.name, pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(envm.env().AUTH_SECRET)));
}
const cacheOf = async (id: string) => (await dbm.db().select({ c: T().contacts.consent }).from(T().contacts).where(eq(T().contacts.id, id)))[0].c as Record<string, string>;
const journal = (id: string) => dbm.db().select().from(T().consentRecords).where(eq(T().consentRecords.contactId, id)).orderBy(T().consentRecords.createdAt);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetW4c();
  auth = await import("@/lib/auth");
  envm = await import("@/lib/env");
  C = await import("@/lib/consent");
  H = await import("@/lib/health/service");
  G = await import("@/lib/health/guard");
  BK = await import("@/lib/crm/bookings");
  AR = await import("@/lib/today/arrive");
  TK = await import("@/lib/crm/tasks");
  CRM = await import("@/lib/crm/service");
  IMP = await import("@/lib/crm/import");
  FMT = await import("@/lib/activity/format");
  mut = await import("@/lib/mutate");
  (await import("@/lib/notify")).setDeliver(async () => undefined);
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await dbm.db().execute(sql`truncate waivers, consent_records, tasks, domain_events, audit_log, client_links, bookings, activities, users, notifications, subscriptions, payments, contacts, conversations, messages restart identity cascade`);
  owner = await mkUser("owner@t.l", { role: "owner", job: "owner" });
  mgr = await mkUser("mgr@t.l");
  admin = await mkUser("admin@t.l", { role: "staff", job: "admin", businesses: ["polar"] });
  jar.clear();
});

describe("consents go through the journal", () => {
  it("contact PATCH: checkbox on → granted row (source staff) + cache; off → withdrawn; unchanged boxes write nothing", async () => {
    const { PATCH } = await import("@/app/api/contacts/[id]/route");
    const c = await contact();
    await signIn(mgr);
    const patch = (consent: Record<string, boolean>) => PATCH(new Request("http://x/api/contacts/" + c.id, { method: "PATCH", body: JSON.stringify({ consent }) }), { params: Promise.resolve({ id: c.id }) });
    expect((await patch({ whatsapp: true, email: false })).status).toBe(200);
    let rows = await journal(c.id);
    expect(rows.map((r) => [r.purpose, r.status, r.source])).toEqual([["marketing_whatsapp", "granted", "staff"]]);
    expect(Object.keys(await cacheOf(c.id))).toEqual(["whatsapp"]);
    await patch({ whatsapp: true, email: false });
    expect(await journal(c.id)).toHaveLength(1);
    await patch({ whatsapp: false });
    rows = await journal(c.id);
    expect(rows.map((r) => r.status)).toEqual(["granted", "withdrawn"]);
    expect(await cacheOf(c.id)).toEqual({});
    const [a] = await dbm.db().select().from(T().auditLog).where(and(eq(T().auditLog.entityId, c.id), eq(T().auditLog.actorId, mgr.id))).orderBy(desc(T().auditLog.createdAt)).limit(1);
    expect(a.changes).toHaveProperty("consent.marketing_whatsapp");
  });

  it("CSV import: consent cell → journal (source import); an «отписан» row withdraws every marketing consent", async () => {
    const old = await contact({ phone: "+37129990001", email: "old@example.lv" });
    await mut.withTx((tx) => C.grantConsent(tx, old.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", actor: mut.SYSTEM }));
    const csv = "Имя,Телефон,Почта,Согласие,Отписан\nНовая Анна,+37129990002,anna@example.lv,да,\nOld Client,+37129990001,old@example.lv,,да\n";
    const a = IMP.analyzeContactsCsv(new TextEncoder().encode(csv));
    expect(a.rows.map((r) => r.unsubscribed)).toEqual([false, true]);
    const rep = await IMP.importContacts(a, { business: "polar", importConsent: true });
    expect(rep.created).toBe(1);
    const [anna] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.phone, "+37129990002"));
    const aj = await journal(anna.id);
    expect(aj.map((r) => [r.purpose, r.source])).toEqual([["marketing_whatsapp", "import"], ["marketing_email", "import"]]);
    expect(Object.keys(await cacheOf(anna.id)).sort()).toEqual(["email", "whatsapp"]);
    expect((await journal(old.id)).map((r) => r.status)).toEqual(["granted", "withdrawn"]);
    expect(await cacheOf(old.id)).toEqual({});
  });

  it("incoming STOP withdraws all marketing, a longer sentence does not, service messages still pass the gate", async () => {
    const c = await contact();
    await mut.withTx(async (tx) => {
      await C.grantConsent(tx, c.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", actor: mut.SYSTEM });
      await C.grantConsent(tx, c.id, { purpose: "marketing_email", channel: "email", source: "staff", actor: mut.SYSTEM });
    });
    const inbound = (text: string, id: string) => CRM.ingestInbound({ business: "polar", channel: "whatsapp", threadId: c.phone!, contact: { name: c.name, phone: c.phone! }, text, externalMessageId: id });
    await inbound("Не нужно STOP присылать мне такие длинные сообщения, спасибо большое", "m1");
    expect(Object.keys(await cacheOf(c.id)).sort()).toEqual(["email", "whatsapp"]);
    await inbound("STOP", "m2");
    expect(await cacheOf(c.id)).toEqual({});
    const rows = (await journal(c.id)).filter((r) => r.status === "withdrawn");
    expect(rows.map((r) => r.source)).toEqual(["chat", "chat"]);
    expect((await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: true })).ok).toBe(false);
    expect(await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: false })).toEqual({ ok: true });
    expect(C.isStopMessage("Отписаться")).toBe(true);
    expect(C.isStopMessage("stop!")).toBe(true);
    expect(C.isStopMessage("пожалуйста, не останавливайте запись")).toBe(false);
  });

  it("rating request (4B) is a service message: no marketing ref, passes the gate after STOP", async () => {
    const c = await contact();
    await mut.withTx((tx) => C.revokeAllMarketing(tx, c.id, { source: "chat", actor: mut.SYSTEM }));
    for (const ref of ["rule:feedback_ask:booking:b1", "rule:feedback_ask:order:o1", "rule:waiver_request:b1"]) {
      expect(C.isMarketingRef(ref), ref).toBe(false);
      expect(await C.checkSend({ contactId: c.id, channel: "whatsapp", marketing: C.isMarketingRef(ref) })).toEqual({ ok: true });
    }
    expect(C.isMarketingRef("auto:winback_30:x")).toBe(true);
  });
});

describe("red questionnaire and «Пришёл»", () => {
  const redWaiver = async (contactId: string) => {
    const r = await mut.withTx((tx) => H.signWaiver(tx, { contactId, items: ["pacemaker"], signedName: "Anna Test", ipHash: "h", actor: { kind: "client_link", id: "l1" } } as never));
    expect(r.result).toBe("blocked");
  };
  const booking = async (contactId: string, id: string) => {
    await dbm.db().insert(T().bookings).values({ id, startsAt: new Date(Date.now() + 3600_000), contactId, status: "booked", origin: "manual", serviceTitle: "Купель", amount: "25.00", raw: { payMode: "paid" } });
    return id;
  };

  it("bookingAction attend: blocked without confirmation (no health details in the text), allowed with a logged confirmation", async () => {
    const c = await contact();
    await redWaiver(c.id);
    const id = await booking(c.id, "red1");
    const err = await BK.bookingAction(id, { action: "attend" }, { id: mgr.id, name: "mgr" }).catch((e) => e);
    expect(err).toBeInstanceOf(G.HealthBlockError);
    expect(err.httpStatus).toBe(409);
    expect(err.extra).toEqual({ code: "health_blocked" });
    expect(err.message).toMatch(/допуск не подтверждён/);
    expect(err.message).not.toMatch(/кардио|pacemaker|здоров/i);
    expect((await dbm.db().select().from(T().bookings).where(eq(T().bookings.id, id)))[0].status).toBe("booked");
    const r = await BK.bookingAction(id, { action: "attend", healthOverride: { userId: mgr.id, name: "mgr" } }, { id: mgr.id, name: "mgr" });
    expect(r.booking.status).toBe("attended");
    const [au] = await dbm.db().select().from(T().auditLog).where(and(eq(T().auditLog.entityType, "booking"), eq(T().auditLog.entityId, id)));
    expect(au).toMatchObject({ actorKind: "user", actorId: mgr.id });
    expect(au.changes).toEqual({ healthOverride: [null, "confirmed"] });
    const acts = await dbm.db().select().from(T().activities).where(eq(T().activities.contactId, c.id));
    expect(acts.some((a) => /допуск подтверждён вручную/.test(a.text))).toBe(true);
  });

  it("arrive() (Today, one tap) is blocked the same way; an owner decision «допущен» lifts the block; other badges never block", async () => {
    const c = await contact();
    await redWaiver(c.id);
    await booking(c.id, "red2");
    await expect(AR.arrive("red2", { id: admin.id, name: "admin" })).rejects.toBeInstanceOf(G.HealthBlockError);
    const ok = await AR.arrive("red2", { id: admin.id, name: "admin" }, { healthOverride: { userId: admin.id, name: "admin" } });
    expect(ok.status).toBe("attended");
    // owner decision «allowed» → badge ok → no block
    const c2 = await contact();
    await redWaiver(c2.id);
    const [w] = await dbm.db().select().from(T().waivers).where(eq(T().waivers.contactId, c2.id));
    await dbm.db().update(T().waivers).set({ decision: "allowed" }).where(eq(T().waivers.id, w.id));
    await booking(c2.id, "ok2");
    expect((await AR.arrive("ok2", { id: admin.id, name: "admin" })).status).toBe("attended");
    // needs_review is not red
    const c3 = await contact();
    await mut.withTx((tx) => H.signWaiver(tx, { contactId: c3.id, items: ["pressure"], signedName: "A B", ipHash: "h", actor: { kind: "client_link", id: "l2" } } as never));
    await booking(c3.id, "rev3");
    expect((await AR.arrive("rev3", { id: admin.id, name: "admin" })).status).toBe("attended");
  });

  it("who may confirm (D-46, review-wave4 P1-1): the owner and a Polar manager with the health right; not the administrator, not a plain manager", async () => {
    expect(G.canConfirmHealth(await auth.sessionFromUser(owner))).toBe(true);
    expect(G.canConfirmHealth(await auth.sessionFromUser(mgr))).toBe(false);
    expect(G.canConfirmHealth(await auth.sessionFromUser(admin))).toBe(false);
    const adminS = await auth.sessionFromUser(admin);
    expect(() => G.healthOverrideOf(adminS, true)).toThrow(/подтверждает владелец/);
    const hm = await mkUser("hm@t.l", { canHealth: true, businesses: ["polar"] });
    expect(G.canConfirmHealth(await auth.sessionFromUser(hm))).toBe(true);
    const hmHs = await mkUser("hmhs@t.l", { canHealth: true, businesses: ["homestory"] });
    expect(G.canConfirmHealth(await auth.sessionFromUser(hmHs))).toBe(false);
    const smm = await mkUser("smm@t.l", { role: "staff", job: "smm", businesses: ["homestory"] });
    const smmS = await auth.sessionFromUser(smm);
    expect(G.canConfirmHealth(smmS)).toBe(false);
    expect(() => G.healthOverrideOf(smmS, true)).toThrow(/подтверждает владелец/);
    expect(G.healthOverrideOf(smmS, undefined)).toBeNull();
  });

  it("API: 409 with the machine code; the administrator cannot confirm (403), the owner can (200)", async () => {
    const { POST } = await import("@/app/api/today/arrive/route");
    const c = await contact();
    await redWaiver(c.id);
    await booking(c.id, "red3");
    await signIn(admin);
    const post = (body: object) => POST(new Request("http://x/api/today/arrive", { method: "POST", body: JSON.stringify(body) }));
    const r1 = await post({ bookingId: "red3" });
    expect(r1.status).toBe(409);
    expect(await r1.json()).toMatchObject({ code: "health_blocked", error: expect.stringMatching(/допуск не подтверждён/) });
    const r2 = await post({ bookingId: "red3", confirmHealth: true });
    expect(r2.status).toBe(403);
    expect((await dbm.db().select().from(T().bookings).where(eq(T().bookings.id, "red3")))[0].status).toBe("booked");
    await signIn(owner);
    const r3 = await post({ bookingId: "red3", confirmHealth: true });
    expect(r3.status).toBe(200);
  });
});

describe("client-link tokens leave closed drafts", () => {
  const TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ"; // 43 chars
  const draft = `Здравствуйте! Заполните анкету: https://panel.example.com/w/${TOKEN}\nСпасибо!`;
  const mk = async (over: Record<string, unknown> = {}) => {
    const c = await contact();
    const [t] = await dbm.db().insert(T().tasks).values({ title: "Отправить вручную", kind: "outbox", draft, contactId: c.id, business: "polar", ...over } as never).returning();
    return t;
  };

  it("done and cancelled scrub the token from draft and description; open tasks and other texts are untouched", async () => {
    expect(TOKEN).toHaveLength(43);
    const a = await mk({ description: `ссылка /f/${TOKEN}` });
    const b = await mk();
    const open = await mk();
    await mut.withTx((tx) => TK.setTaskStatus(tx, a.id, "done", mut.SYSTEM));
    await mut.withTx((tx) => TK.setTaskStatus(tx, b.id, "cancelled", mut.SYSTEM));
    await mut.withTx((tx) => TK.setTaskStatus(tx, open.id, "in_progress", mut.SYSTEM));
    const get = async (id: string) => (await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, id)))[0];
    const ga = await get(a.id), gb = await get(b.id), go = await get(open.id);
    expect(ga.draft).toBe("Здравствуйте! Заполните анкету: https://panel.example.com/w/[ссылка закрыта]\nСпасибо!");
    expect(ga.description).toBe("ссылка /f/[ссылка закрыта]");
    expect(gb.draft).not.toContain(TOKEN);
    expect(go.draft).toContain(TOKEN);
    // the legacy 22-char quote link is not a client link and stays
    const { scrubLinkTokens } = await import("@/lib/links/token");
    expect(scrubLinkTokens("https://x/q/abcdefghijklmnopqrstuv")).toBe("https://x/q/abcdefghijklmnopqrstuv");
  });

  it("sending the draft (level 4) closes the task and the token is gone from it", async () => {
    const t = await mk({ refKey: "rule:waiver_request:zz" });
    const { sendDraftTask } = await import("@/lib/engine/actions");
    const r = await sendDraftTask(t, "polar");
    expect(r.sent).toBe(false); // no channel connected in tests: the task stays «К отправке» with its link
    expect((await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, t.id)))[0].draft).toContain(TOKEN);
    await TK.closeTasks([t.id]);
    expect((await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, t.id)))[0].draft).not.toContain(TOKEN);
  });
});

describe("history lines", () => {
  it("consent.* and feedback fields read as words", () => {
    const ch = FMT.formatChanges({ "consent.marketing_whatsapp": [null, "granted"] }, undefined, new Map(), "contact");
    expect(ch[0]).toMatchObject({ label: "Согласие: Рассылки: WhatsApp", from: "—", to: "Дано" });
    expect(FMT.changeSummary("update", "Клиент", ch)).toBe("записал(а) согласие: Рассылки: WhatsApp");
    const w = FMT.formatChanges({ "consent.marketing_email": ["granted", "withdrawn"] }, undefined, new Map(), "contact");
    expect(w[0].to).toBe("Отозвано");
    expect(FMT.changeSummary("update", "Клиент", w)).toBe("отозвал(а) согласие: Рассылки: e-mail");
    const f = FMT.formatChanges({ rating: [null, 2], source: [null, "visit"], status: ["new", "in_progress"] }, { status: { label: "Статус", kind: "status" } } as never, new Map(), "feedback");
    expect(f.map((x) => [x.label, x.to])).toEqual([["Оценка", "2 из 5"], ["Источник", "После визита"], ["Статус", "В работе"]]);
    expect(f[2].from).toBe("Новый");
    const h = FMT.formatChanges({ healthOverride: [null, "confirmed"] }, undefined, new Map(), "booking");
    expect(FMT.changeSummary("update", "Запись", h)).toBe("подтвердил(а) допуск по анкете");
  });
});
