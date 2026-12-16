/**
 * Wave 2A engine: dispatcher, idempotency, collectors with an age limit, rule switch legacy → engine without duplicates,
 * failures after 5 attempts, levels, task/SLA/deal sweeps, deleted files sweeper, ENGINE_INLINE.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetEngineDb } from "./engine-setup";

useTestEnv();
for (const k of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID_POLAR", "WHATSAPP_PHONE_ID_HOMESTORY", "POSTMARK_TOKEN"]) delete process.env[k];
delete process.env.ENGINE_INLINE;

let dbm: typeof import("@/lib/db");
let E: typeof import("@/lib/engine");
let svc: typeof import("@/lib/crm/service");
let auto: typeof import("@/lib/crm/automations");
let rules: typeof import("@/lib/crm/rules");
let events: typeof import("@/lib/crm/events");
let quote: typeof import("@/lib/quote");
let mutate: typeof import("@/lib/mutate");
let bookings: typeof import("@/lib/crm/bookings");
let payments: typeof import("@/lib/crm/payments");
let notify: typeof import("@/lib/notify");
let ownerId = "";

const T = () => dbm.schema;
const H = 3600_000, D = 24 * H;
/** 12:00 UTC tomorrow (13:00/14:00 Riga): inside the sending window whenever the test runs. */
const NOW = (() => { const d = new Date(Date.now() + D); d.setUTCHours(10, 0, 0, 0); return d; })();

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetEngineDb();
  E = await import("@/lib/engine");
  svc = await import("@/lib/crm/service");
  auto = await import("@/lib/crm/automations");
  rules = await import("@/lib/crm/rules");
  events = await import("@/lib/crm/events");
  quote = await import("@/lib/quote");
  mutate = await import("@/lib/mutate");
  bookings = await import("@/lib/crm/bookings");
  payments = await import("@/lib/crm/payments");
  notify = await import("@/lib/notify");
  notify.setDeliver(async () => undefined); // no Telegram in tests
  await auto.ensureDefaultAutomations(); // legacy rules on the bus + automations rows
  await E.ensureEngineRules();
  const [u] = await dbm.db().insert(T().users).values({ email: "owner@test", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = u.id;
});
afterAll(async () => {
  rules.unregisterRules();
  // resetDb() of other test files does not know the wave 2 tables: leave every rule in legacy mode for them
  await dbm.db().execute(sql`truncate automation_rules, automation_runs`);
  await dbm.closeDb();
});

let seq = 0;
async function contact(business: "polar" | "homestory" = "polar", extra: Partial<typeof dbm.schema.contacts.$inferInsert> = {}) {
  seq++;
  const [c] = await dbm.db().insert(T().contacts).values({
    name: `Klients ${seq}`, phone: `+3712000${String(seq).padStart(4, "0")}`, businesses: [business], source: "phone",
    consent: { whatsapp: new Date().toISOString() }, language: "ru", ...extra,
  }).returning();
  return c;
}
const tasksLike = async (pattern: string) => dbm.db().select().from(T().tasks).where(like(T().tasks.refKey, pattern));
const runsOf = async (ruleKey: string) => dbm.db().select().from(T().automationRuns).where(eq(T().automationRuns.ruleKey, ruleKey));
const drain = (now = NOW) => E.drainEngine({ now });

async function draftQuote(orderId: string) {
  seq++;
  const [q] = await dbm.db().insert(T().quotes).values({
    orderId, number: `Q-${seq}`, lines: [{ title: "Шторы", qty: 1, unit: "шт", price: 400 }], token: `tok-${seq}-${Math.random()}`, status: "draft",
  }).returning();
  return q;
}
async function hsOrder(kind: "cleaning" | "sewing" = "sewing", extra: Record<string, unknown> = {}) {
  const c = await contact("homestory");
  const o = await svc.createOrder({ kind, contactId: c.id, address: "Rīga", total: "500", ...extra } as never);
  return { c, o };
}

// ------------------------------------------------------------------ criterion 1

describe("criterion: the same event twice → one run", () => {
  it("re-delivery, a second event about the same quote and two parallel dispatchers give one run and one task", async () => {
    await E.setRuleEngine("hs.quote_followup", true);
    const { o } = await hsOrder();
    const q = await draftQuote(o.id);
    await quote.sendQuote(q.id);
    // engine owns the rule: the legacy bus handler stayed silent, the task comes only from the dispatcher
    expect(await tasksLike(`rule:quote_followup:${q.id}`)).toHaveLength(0);
    await drain();
    expect(await tasksLike(`rule:quote_followup:${q.id}`)).toHaveLength(1);
    const ev = (await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "quote.sent")))[0];
    expect(ev.dispatchedAt).not.toBeNull();

    // 1) the same event delivered again (lost ack / second worker)
    await dbm.db().update(T().domainEvents).set({ dispatchedAt: null }).where(eq(T().domainEvents.id, ev.id));
    await drain();
    // 2) a second event about the same quote (no dedupe key)
    await mutate.withTx((tx) => mutate.emit(tx, "quote.sent", { data: { quoteId: q.id, version: 1 }, entity: { type: "quote", id: q.id }, business: "homestory" }));
    // 3) two dispatchers at once
    await Promise.all([drain(), drain(), drain()]);
    expect((await runsOf("hs.quote_followup")).filter((r) => r.idempotencyKey === `hs.quote_followup:${q.id}`)).toHaveLength(1);
    expect(await tasksLike(`rule:quote_followup:${q.id}`)).toHaveLength(1);

    // the producer dedupes a double click: one domain event per quote
    await quote.sendQuote(q.id);
    expect((await dbm.db().select().from(T().domainEvents).where(and(eq(T().domainEvents.name, "quote.sent"), eq(T().domainEvents.entityId, q.id))))).toHaveLength(2);
  });

  it("parallel dispatchers never take the same event (skip locked): each event is handled once", async () => {
    await E.setRuleEngine("hs.quote_followup", true);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const { o } = await hsOrder();
      const q = await draftQuote(o.id);
      await quote.sendQuote(q.id);
      ids.push(q.id);
    }
    await Promise.all([E.dispatchBatch(3, NOW), E.dispatchBatch(3, NOW), E.dispatchBatch(3, NOW), drain()]);
    for (const id of ids) {
      expect((await runsOf("hs.quote_followup")).filter((r) => r.idempotencyKey === `hs.quote_followup:${id}`)).toHaveLength(1);
      expect(await tasksLike(`rule:quote_followup:${id}`)).toHaveLength(1);
    }
    const [{ n }] = await dbm.db().select({ n: sql<number>`count(*)::int` }).from(T().domainEvents).where(sql`dispatched_at is null and failed_at is null`);
    expect(n).toBe(0);
  });
});

// ------------------------------------------------------------------ criterion 2

describe("criterion: worker down for 3 hours", () => {
  it("visit reminders go out for visits still ahead and never for visits already past", async () => {
    await E.setRuleEngine("polar.reminder_24h", true);
    const mk = async (id: string, startsAt: Date) => {
      const c = await contact("polar");
      await dbm.db().insert(T().bookings).values({ id, startsAt, contactId: c.id, status: "booked", origin: "manual" });
    };
    // The worker last ran at NOW − 3 h. Meanwhile: one visit already started (and the 3 h gap swallowed its old time window),
    // two visits ahead within 24 h, one beyond 24 h.
    await mk("down-past", new Date(NOW.getTime() - 1 * H));
    await mk("down-soon", new Date(NOW.getTime() + 1 * H));
    await mk("down-late", new Date(NOW.getTime() + 23 * H));
    await mk("down-far", new Date(NOW.getTime() + 25 * H));
    // An event that was written before the outage for a visit that has started by now (the worker died before dispatching it).
    await mk("down-stale", new Date(NOW.getTime() - 0.5 * H));
    await mutate.withTx((tx) => E.emitEvent(tx, "booking.upcoming", {
      data: { startsAt: new Date(NOW.getTime() - 0.5 * H).toISOString() }, entity: { type: "booking", id: "down-stale" }, business: "polar",
      dedupeKey: `booking.upcoming:down-stale:${new Date(NOW.getTime() - 0.5 * H).toISOString()}`, occurredAt: new Date(NOW.getTime() - 3 * H),
    }));

    // legacy is silent for the switched automation, whatever its time window says
    await auto.runAutomations(NOW);
    expect(await tasksLike("auto:reminder_24h:down-%")).toHaveLength(0);

    // the worker comes back: one sweep + dispatch
    await E.runSweeps(NOW);
    await drain();
    const keys = (await tasksLike("auto:reminder_24h:down-%")).map((t) => t.refKey).sort();
    expect(keys).toEqual(["auto:reminder_24h:down-late", "auto:reminder_24h:down-soon"]);
    const stale = (await runsOf("polar.reminder_24h")).find((r) => r.entityId === "down-stale");
    expect(stale?.status).toBe("skipped");
    expect(stale?.reason).toMatch(/начался/);

    // more sweeps (several workers, every minute) never add anything
    await E.runSweeps(NOW);
    await E.runSweeps(new Date(NOW.getTime() + 60_000));
    await drain(new Date(NOW.getTime() + 60_000));
    expect(await tasksLike("auto:reminder_24h:down-%")).toHaveLength(2);
    expect((await runsOf("polar.reminder_24h")).filter((r) => r.status === "succeeded")).toHaveLength(2);
  });

  it("a visit moved after its reminder event gets a reminder for the new time only", async () => {
    await E.setRuleEngine("polar.reminder_24h", true);
    const c = await contact("polar");
    const t1 = new Date(NOW.getTime() + 5 * H);
    await dbm.db().insert(T().bookings).values({ id: "moved-1", startsAt: t1, contactId: c.id, status: "booked", origin: "manual" });
    await E.runSweeps(NOW);
    // moved before the dispatcher ran
    await dbm.db().update(T().bookings).set({ startsAt: new Date(NOW.getTime() + 30 * H) }).where(eq(T().bookings.id, "moved-1"));
    await drain();
    expect((await runsOf("polar.reminder_24h")).find((r) => r.entityId === "moved-1")?.status).toBe("skipped");
    expect(await tasksLike("auto:reminder_24h:moved-1")).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ criterion 3

/**
 * One rule at a time: trigger in legacy mode → switch → dispatcher → trigger again. Exactly one task (or claim) per object.
 */
async function switchWithoutDuplicates(ruleKey: string, legacy: () => Promise<void>, engine: () => Promise<void>, refPattern: string) {
  await E.setRuleEngine(ruleKey, false);
  await legacy();
  expect(await tasksLike(refPattern), `${ruleKey}: legacy made the task`).toHaveLength(1);
  await E.setRuleEngine(ruleKey, true);
  await drain(); // events written while the rule was legacy are picked up now — the refKey protects them
  await engine();
  await drain();
  await legacy(); // legacy handler is silent after the switch
  await drain();
  expect(await tasksLike(refPattern), `${ruleKey}: no duplicate after the switch`).toHaveLength(1);
}

describe("criterion: switching rules one by one never duplicates a task", () => {
  it("hs.quote_followup", async () => {
    const { o } = await hsOrder();
    const q = await draftQuote(o.id);
    await switchWithoutDuplicates("hs.quote_followup",
      async () => { await quote.sendQuote(q.id); },
      async () => { await mutate.withTx((tx) => mutate.emit(tx, "quote.sent", { data: { quoteId: q.id, version: 1 }, entity: { type: "quote", id: q.id } })); },
      `rule:quote_followup:${q.id}`);
  });

  it("hs.measure_reminder", async () => {
    const { o } = await hsOrder("sewing", { measureAt: new Date(Date.now() + 3 * D) });
    await switchWithoutDuplicates("hs.measure_reminder",
      async () => { await svc.moveOrder(o.id, "new"); await svc.moveOrder(o.id, "measure"); },
      async () => { await svc.moveOrder(o.id, "new"); await svc.moveOrder(o.id, "measure"); },
      `rule:measure_reminder:${o.id}:%`);
  });

  it("money.debt_reminder (after delivery and the /finance button)", async () => {
    const { o } = await hsOrder("cleaning");
    await switchWithoutDuplicates("money.debt_reminder",
      async () => { await svc.moveOrder(o.id, "in_work"); await svc.moveOrder(o.id, "delivery"); },
      async () => { await svc.moveOrder(o.id, "in_work"); await svc.moveOrder(o.id, "delivery"); },
      `rule:debt:${o.id}`);
    // the button: legacy bus + event, then engine
    const { o: o2, c: c2 } = await hsOrder("cleaning");
    const button = async () => {
      await mutate.withTx((tx) => mutate.emit(tx, "debt.reminder_requested", { data: { orderId: o2.id }, entity: { type: "order", id: o2.id }, dedupeKey: `debt.reminder_requested:${o2.id}:${Date.now()}` }));
      await events.emit("debt_reminder", { orderId: o2.id, contactId: c2.id, amountCents: 50000 });
    };
    await switchWithoutDuplicates("money.debt_reminder", button, button, `rule:debt_reminder:${o2.id}:%`);
  });

  it("polar.no_show and polar.booking_confirm and crm.close_by_ref", async () => {
    const c = await contact("polar");
    const startsAt = new Date(Date.now() + 2 * D);
    await dbm.db().insert(T().bookings).values({ id: "ns-1", startsAt, contactId: c.id, status: "booked", origin: "manual" });
    await switchWithoutDuplicates("polar.no_show",
      async () => { await bookings.bookingAction("ns-1", { action: "restore" }).catch(() => undefined); await bookings.bookingAction("ns-1", { action: "no_show" }); },
      async () => { await bookings.bookingAction("ns-1", { action: "restore" }); await bookings.bookingAction("ns-1", { action: "no_show" }); },
      "rule:no_show:ns-1");

    const c2 = await contact("polar");
    await dbm.db().insert(T().bookings).values({ id: "bc-1", startsAt, contactId: c2.id, status: "booked", origin: "manual" });
    const created = async () => {
      await mutate.withTx((tx) => mutate.emit(tx, "booking.created", { data: { origin: "manual" }, entity: { type: "booking", id: "bc-1" }, business: "polar", dedupeKey: "booking.created:bc-1" }));
      await events.emit("booking_created", { bookingId: "bc-1", contactId: c2.id, origin: "manual" });
    };
    await switchWithoutDuplicates("polar.booking_confirm", created, created, `booking:bc-1:%`);

    // close_by_ref: an open «new lead» task of the client is closed by the booking, by either path, exactly once
    await E.setRuleEngine("crm.close_by_ref", true);
    await dbm.db().insert(T().tasks).values({ title: "Ответить", refKey: `rule:new_lead:conv-${c2.id}`, business: "polar", contactId: c2.id });
    await mutate.withTx((tx) => mutate.emit(tx, "booking.created", { data: { origin: "manual" }, entity: { type: "booking", id: "bc-1" }, business: "polar" }));
    await drain();
    const [lead] = await tasksLike(`rule:new_lead:conv-${c2.id}`);
    expect(lead.status).toBe("done");
  });

  it("crm.close_by_ref closes the debt task when the order is paid in full", async () => {
    await E.setRuleEngine("crm.close_by_ref", true);
    await E.setRuleEngine("money.debt_reminder", true);
    const { o } = await hsOrder("cleaning");
    await svc.moveOrder(o.id, "in_work"); await svc.moveOrder(o.id, "delivery");
    await drain();
    expect((await tasksLike(`rule:debt:${o.id}`))[0].status).toBe("todo");
    await payments.recordPayment({ orderId: o.id, amountCents: 50000, clientKey: `pay-${o.id}` });
    await drain();
    expect((await tasksLike(`rule:debt:${o.id}`))[0].status).toBe("done");
  });

  it("crm.new_lead and hs.lead_reply (first message of a new dialog)", async () => {
    await dbm.db().delete(T().tasks).where(like(T().tasks.refKey, "rule:new_lead:conv-%")); // fixture of the close_by_ref test
    let n = 0;
    const inbound = (business: "polar" | "homestory") => async () => {
      n++;
      await svc.ingestInbound({ business, channel: "whatsapp", threadId: `371999${business}`, contact: { name: "Lead", phone: `+371999${business === "polar" ? 1 : 2}` }, text: `hi ${n}`, externalMessageId: `m-${business}-${n}` });
    };
    await switchWithoutDuplicates("crm.new_lead", inbound("polar"), inbound("polar"), "rule:new_lead:%");
    // second message of the same dialog: no event with first=true, no task
    const ev = await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "conversation.message_received"));
    expect(ev.filter((e) => (e.payload as { first?: boolean }).first)).toHaveLength(1);

    await dbm.db().update(T().automations).set({ enabled: true }).where(eq(T().automations.key, "lead_reply"));
    await E.updateRule("hs.lead_reply", { level: 3 });
    // legacy: the webhook handler calls onNewLead after ingestInbound; engine: the event of the first message
    const hsLegacy = async () => {
      await inbound("homestory")();
      const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.phone, "+3719992"));
      await auto.onNewLead("homestory", c);
    };
    await switchWithoutDuplicates("hs.lead_reply", hsLegacy, inbound("homestory"), "auto:lead_reply:%");
    // engine only: a brand-new HomeStory dialog gets its «Отправить вручную» reply from the dispatcher
    await svc.ingestInbound({ business: "homestory", channel: "whatsapp", threadId: "371888", contact: { name: "New", phone: "+371888" }, text: "hello", externalMessageId: "m-new-1" });
    expect(await tasksLike("auto:lead_reply:%")).toHaveLength(1);
    await drain(new Date(Date.now() + 7 * H)); // the worker was down 7 h: an old «first message» gets no autoreply
    expect(await tasksLike("auto:lead_reply:%")).toHaveLength(1);
    await svc.ingestInbound({ business: "homestory", channel: "whatsapp", threadId: "371887", contact: { name: "New2", phone: "+371887" }, text: "hello", externalMessageId: "m-new-2" });
    await drain(new Date());
    expect(await tasksLike("auto:lead_reply:%")).toHaveLength(2);
  });

  it("automessages: polar.after_visit, polar.winback, hs.clean_again (sweeps)", async () => {
    const c = await contact("polar", { visits: 3, lastVisitAt: new Date(NOW.getTime() - 40 * D) });
    await dbm.db().insert(T().bookings).values({ id: "av-1", startsAt: new Date(NOW.getTime() - 4 * H), contactId: c.id, status: "attended", origin: "manual" });
    const legacy = async () => { await auto.runAutomations(NOW); };
    const engine = async () => { await E.runSweeps(NOW); };
    await switchWithoutDuplicates("polar.after_visit", legacy, engine, "auto:after_visit:av-1");
    await switchWithoutDuplicates("polar.winback", legacy, engine, `auto:winback_30:${c.id}:%`);
    const { o } = await hsOrder("cleaning");
    await dbm.db().update(T().orders).set({ stage: "done", stageChangedAt: new Date(NOW.getTime() - 335 * D) }).where(eq(T().orders.id, o.id));
    await switchWithoutDuplicates("hs.clean_again", legacy, engine, `auto:clean_again:${o.id}`);
  });
});

// ------------------------------------------------------------------ failures, levels, sweeps

describe("failures", () => {
  it("a rule failing 5 times → event failed, run failed, one owner notification", async () => {
    E.defineRule({
      key: "test.boom", title: "Тест", business: null, on: ["deal.stage_changed"], defaultLevel: 4, maxLevel: 4,
      run: async () => { throw new Error("канал ответил 500"); },
    });
    await E.ensureEngineRules();
    const c = await contact("homestory");
    const d = await svc.createDeal({ business: "homestory", contactId: c.id, title: "Шторы", stage: "new" });
    await svc.moveDeal(d.id, { stage: "measure" });
    for (let i = 1; i <= 7; i++) await E.drainEngine({ now: new Date(NOW.getTime() + i * 10 * 60_000) });
    const [ev] = await dbm.db().select().from(T().domainEvents).where(and(eq(T().domainEvents.name, "deal.stage_changed"), eq(T().domainEvents.entityId, d.id)));
    expect(ev.attempts).toBe(5);
    expect(ev.failedAt).not.toBeNull();
    const [run] = await runsOf("test.boom");
    expect(run.status).toBe("failed");
    expect(run.attempts).toBe(5);
    expect(run.error).toMatch(/500/);
    // Only what THIS failure produced (entity = the deal): other rules due in the same sweep window (serp.daily has no queue in tests) are not ours.
    const failedEvents = (await dbm.db().select().from(T().domainEvents).where(sql`name in ('automation.run_failed', 'event.dispatch_failed')`)).filter((e) => e.entityId === d.id);
    expect(failedEvents.map((e) => e.name).sort()).toEqual(["automation.run_failed", "event.dispatch_failed"]);
    const notes = (await dbm.db().select().from(T().notifications).where(and(eq(T().notifications.userId, ownerId), eq(T().notifications.kind, "run_failed")))).filter((n) => n.entityId === d.id);
    expect(notes.length).toBe(2); // one per rule and one per event name (aggregated per hour), none repeated
    expect(new Set(notes.map((n) => n.dedupeKey)).size).toBe(2);
    await E.updateRule("test.boom", { enabled: false });
  });
});

describe("levels and engine-only rules", () => {
  it("crm.deal_stale: level 0 does nothing, level 1 creates one task for the deal owner", async () => {
    const c = await contact("homestory");
    const [d] = await dbm.db().insert(T().deals).values({ business: "homestory", contactId: c.id, title: "Тюль", stage: "new", ownerId, stageChangedAt: new Date(NOW.getTime() - 10 * D) }).returning();
    await E.updateRule("crm.deal_stale", { level: 0 });
    await E.runSweeps(NOW); await drain();
    expect(await tasksLike(`rule:deal_stale:${d.id}:%`)).toHaveLength(0);
    expect((await runsOf("crm.deal_stale")).find((r) => r.entityId === d.id)?.status).toBe("skipped");

    // a new occasion (the deal moved and stalled again) at level 1
    await dbm.db().update(T().deals).set({ stageChangedAt: new Date(NOW.getTime() - 9 * D) }).where(eq(T().deals.id, d.id));
    await E.updateRule("crm.deal_stale", { level: 1 });
    await E.runSweeps(NOW); await drain(); await E.runSweeps(NOW); await drain();
    const t = await tasksLike(`rule:deal_stale:${d.id}:%`);
    expect(t).toHaveLength(1);
    expect(t[0].assigneeId).toBe(ownerId);
  });

  it("levels are capped by maxLevel", async () => {
    const cfg = await E.updateRule("polar.winback", { level: 4 });
    expect(cfg.level).toBe(3);
  });

  it("team.task_due_reminder and team.task_overdue: one notification per occasion, +24 h to the owner", async () => {
    const [w] = await dbm.db().insert(T().users).values({ email: "anna@test", name: "Анна", passwordHash: "x", role: "staff", job: "admin" }).returning();
    const [soon] = await dbm.db().insert(T().tasks).values({ title: "Позвонить", assigneeId: w.id, dueAt: new Date(NOW.getTime() + 30 * 60_000) }).returning();
    const [late] = await dbm.db().insert(T().tasks).values({ title: "Замер", assigneeId: w.id, dueAt: new Date(NOW.getTime() - 30 * H) }).returning();
    for (let i = 0; i < 3; i++) { await E.runSweeps(NOW); await drain(); }
    const mine = await dbm.db().select().from(T().notifications).where(eq(T().notifications.userId, w.id));
    expect(mine.filter((n) => n.kind === "due_soon" && n.entityId === soon.id)).toHaveLength(1);
    expect(mine.filter((n) => n.kind === "overdue" && n.entityId === late.id)).toHaveLength(1);
    const owner = await dbm.db().select().from(T().notifications).where(and(eq(T().notifications.userId, ownerId), eq(T().notifications.kind, "overdue")));
    expect(owner.filter((n) => n.entityId === late.id)).toHaveLength(1);
  });

  it("crm.sla_escalation: reminder to the owner (no assignee), escalation after 30 more working minutes once more", async () => {
    const c = await contact("polar");
    // 16.12 «Распределение»: эскалация — через `escalation_min` (30) рабочих минут после напоминания; NOW = 12:00 Риги, Polar открыт
    const [conv] = await dbm.db().insert(T().conversations).values({ business: "polar", channel: "whatsapp", externalId: "sla-1", contactId: c.id, status: "open", slaDueAt: new Date(NOW.getTime() - 40 * 60_000) }).returning();
    for (let i = 0; i < 2; i++) { await E.runSweeps(NOW); await drain(); }
    const n = await dbm.db().select().from(T().notifications).where(and(eq(T().notifications.entityId, conv.id), eq(T().notifications.userId, ownerId)));
    expect(n).toHaveLength(2);
  });
});

describe("producers write events in their transaction", () => {
  it("payment, order stage, deal stage, inbound message, quote", async () => {
    const names = (await dbm.db().select({ name: T().domainEvents.name }).from(T().domainEvents)).map((r) => r.name);
    for (const n of ["payment.recorded", "order.stage_changed", "deal.stage_changed", "conversation.message_received", "quote.sent", "booking.no_show"]) expect(names).toContain(n);
  });

  it("ENGINE_INLINE=1: the producer drains the queue itself", async () => {
    process.env.ENGINE_INLINE = "1";
    try {
      await E.setRuleEngine("hs.quote_followup", true);
      const { o } = await hsOrder();
      const q = await draftQuote(o.id);
      await quote.sendQuote(q.id);
      expect(await tasksLike(`rule:quote_followup:${q.id}`)).toHaveLength(1);
    } finally { delete process.env.ENGINE_INLINE; }
  });
});

describe("deleted files sweeper", () => {
  it("removes bytes of a private asset 30 days after its last attachment was deleted, keeps everything else", async () => {
    const storage = await import("@/lib/storage");
    const fs = await import("node:fs/promises");
    const mk = async (key: string, deletedDaysAgo: number | null, visibility: "private" | "public" = "private") => {
      await storage.putObject(key, Buffer.from("x"), "text/plain");
      const [a] = await dbm.db().insert(T().assets).values({ kind: "document", storageKey: key, mime: "text/plain", visibility }).returning();
      await dbm.db().insert(T().attachments).values({ assetId: a.id, entityType: "task", entityId: "t", deletedAt: deletedDaysAgo === null ? null : new Date(NOW.getTime() - deletedDaysAgo * D) });
      return a;
    };
    const old = await mk("att/2026/old.txt", 31);
    const recent = await mk("att/2026/recent.txt", 5);
    const live = await mk("att/2026/live.txt", null);
    const pub = await mk("media/pub.txt", 40, "public");
    expect(await E.sweepDeletedFiles(NOW)).toBe(1);
    expect(await E.sweepDeletedFiles(NOW)).toBe(0);
    const rows = await dbm.db().select().from(T().assets);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(old.id)!.deletedAt).not.toBeNull();
    for (const a of [recent, live, pub]) expect(byId.get(a.id)!.deletedAt).toBeNull();
    await expect(fs.access("/tmp/polar-test-storage/att/2026/old.txt")).rejects.toThrow();
    await fs.access("/tmp/polar-test-storage/att/2026/recent.txt");
  });
});
