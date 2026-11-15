/**
 * Wave 4, package 4B «Обратная связь»: the public page /f/<token> (one tap, same 410, update instead of duplicate, Google link for
 * everyone), processes 36 (ask after a closed visit / handed-over order, not at night, idempotent) and 37 (≤3 → call task + owner
 * notification, ≥4 → nothing), the card actions (task, lab idea, content draft only with consent), access and period statistics.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv } from "./setup-db";
import { resetFeedbackDb } from "./w4b-setup";

useTestEnv();
for (const k of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID_POLAR", "WHATSAPP_PHONE_ID_HOMESTORY", "POSTMARK_TOKEN"]) delete process.env[k];
delete process.env.ENGINE_INLINE;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let E: typeof import("@/lib/engine");
let FB: typeof import("@/lib/feedback");
let L: typeof import("@/lib/links");
let mut: typeof import("@/lib/mutate");
let notify: typeof import("@/lib/notify");
let settings: typeof import("@/lib/settings");
let sendRoute: typeof import("@/app/(public)/f/[token]/send/route");
let page: typeof import("@/app/(public)/f/[token]/page");
const D = () => dbm.db();
const S = () => dbm.schema;
const H = 3_600_000, DAY = 24 * H;
/** 14:00 Riga (winter, UTC+2). */
const NOON = new Date("2026-11-20T12:00:00Z");
let ownerId = "", smmId = "", viewerId = "", masterId = "";
let contactId = "";
let n = 0;

const tctx = (token: string) => ({ params: Promise.resolve({ token }) });
const form = (path: string, body: Record<string, string>, ip = "10.1.0.1") =>
  new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: new URLSearchParams(body).toString() });
const rate = async (token: string, body: Record<string, string>, ip?: string) => sendRoute.POST(form(`/f/${token}/send`, body, ip), tctx(token));
const feedbackRows = () => D().select().from(S().feedback);
const tokenOf = (draft: string) => /\/f\/([A-Za-z0-9_-]{43})/.exec(draft)![1];

async function mkContact(name = "Марина Петрова"): Promise<string> {
  const [c] = await D().insert(S().contacts).values({ name, phone: `+3712000${String(++n).padStart(4, "0")}`, businesses: ["polar", "homestory"] }).returning();
  return c.id;
}
async function mkBooking(over: { endsAt?: Date; status?: string; contactId?: string } = {}) {
  const id = `m_t${++n}`;
  await D().insert(S().bookings).values({ id, startsAt: new Date((over.endsAt ?? NOON).getTime() - H), endsAt: over.endsAt ?? NOON, status: over.status ?? "attended", contactId: over.contactId ?? contactId, origin: "manual" });
  return id;
}
async function mkOrder(stage: "done" | "measure" = "done", at = new Date(NOON.getTime() - 4 * H), cid = contactId) {
  const [o] = await D().insert(S().orders).values({ number: 1000 + ++n, kind: "sewing", stage, contactId: cid, completedAt: stage === "done" ? at : null, stageChangedAt: at }).returning();
  return o;
}
const sweep = (now: Date) => E.runRuleSweeps(now);
const outbox = () => D().select().from(S().tasks).where(eq(S().tasks.kind, "outbox"));
const callTasks = () => D().select().from(S().tasks).where(sql`${S().tasks.refKey} like 'rule:feedback_low:%'`);

/** Issue a link for a booking the way the rule does and return its token. */
async function linkFor(bookingId: string, business: "polar" | "homestory" = "polar") {
  return mut.withTx((tx) => FB.issueFeedbackLink(tx, { ref: { type: "booking", id: bookingId }, contactId, business, actor: mut.SYSTEM }));
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetFeedbackDb();
  E = await import("@/lib/engine");
  FB = await import("@/lib/feedback");
  L = await import("@/lib/links");
  mut = await import("@/lib/mutate");
  notify = await import("@/lib/notify");
  settings = await import("@/lib/settings");
  sendRoute = await import("@/app/(public)/f/[token]/send/route");
  page = await import("@/app/(public)/f/[token]/page");
  notify.setDeliver(async () => undefined);
  await E.ensureEngineRules();
  const mk = async (email: string, name: string, role: string, job: string, businesses: string[]) =>
    (await D().insert(S().users).values({ email, name, passwordHash: "x", role, job, businesses: businesses as never } as never).returning())[0].id;
  ownerId = await mk("owner@test", "Глеб", "owner", "owner", ["polar", "homestory"]);
  smmId = await mk("smm@test", "Анна", "staff", "smm", ["polar", "homestory"]);
  viewerId = await mk("viewer@test", "Наблюдатель", "viewer", "manager", ["polar"]);
  masterId = await mk("master@test", "Мастер", "staff", "master", ["homestory"]);
});
beforeEach(async () => {
  await D().execute(sql`truncate feedback, tasks, client_links, rate_limits, domain_events, audit_log, notifications, automation_runs, bookings, orders, posts, lab_items restart identity cascade`);
  await settings.setSetting("polar.reviewUrl", "");
  await settings.setSetting("homestory.reviewUrl", "");
  settings.clearSettingsCache();
  contactId = await mkContact();
});
afterAll(async () => { await dbm.closeDb(); });

const session = async (id: string) => {
  const { sessionFromUser } = await import("@/lib/auth");
  const [u] = await D().select().from(S().users).where(eq(S().users.id, id));
  return sessionFromUser(u);
};

describe("/f/<token>: rating through the link", () => {
  it("one tap on a star saves the rating; the event and link.submitted are written; the token is nowhere in the database", async () => {
    const b = await mkBooking();
    const l = await linkFor(b);
    const res = await rate(l.token, { rating: "5", text: "", website: "" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/f/${l.token}?sent=send`);
    const rows = await feedbackRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: 5, business: "polar", source: "visit", refType: "booking", refId: b, contactId, status: "new", publicOk: false, text: "" });
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "feedback.received"));
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ feedbackId: rows[0].id, rating: 5, channel: "link" });
    expect((await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "link.submitted")))).toHaveLength(1);
    const dump = JSON.stringify([await feedbackRows(), await D().select().from(S().auditLog), await D().select().from(S().domainEvents), await D().select().from(S().clientLinks)]);
    expect(dump).not.toContain(l.token);
  });

  it("a second submit through the same link updates the row (no duplicate) and keeps the single event per version", async () => {
    const l = await linkFor(await mkBooking());
    await rate(l.token, { rating: "2", text: "Долго ждали" });
    await rate(l.token, { rating: "4", text: "Долго ждали, но ответили на всё", publicOk: "on" });
    const rows = await feedbackRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: 4, publicOk: true, submits: 2, text: "Долго ждали, но ответили на всё" });
    expect(await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "feedback.received"))).toHaveLength(2);
    // the same answer again changes nothing
    await rate(l.token, { rating: "4", text: "Долго ждали, но ответили на всё", publicOk: "on" });
    expect((await feedbackRows())[0].submits).toBe(2);
  });

  it("a closed card is reopened when the client changes the answer", async () => {
    const l = await linkFor(await mkBooking());
    await rate(l.token, { rating: "3" });
    const [r] = await feedbackRows();
    await mut.withTx((tx) => FB.setStatus(tx, r.id, "closed", { kind: "user", id: ownerId }));
    await rate(l.token, { rating: "1" });
    expect((await feedbackRows())[0]).toMatchObject({ status: "new", rating: 1, handledBy: null });
  });

  it("the same 410 (same bytes) for unknown, foreign-purpose, expired and revoked tokens, on POST and on the page link check", async () => {
    const good = await linkFor(await mkBooking());
    const other = await mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "contact", id: contactId }, business: "homestory" }, mut.SYSTEM));
    const expired = await mut.withTx((tx) => L.createLink(tx, { purpose: "feedback", ref: { type: "contact", id: contactId }, business: "polar", expiresAt: new Date(Date.now() - 1000) }, mut.SYSTEM));
    const revoked = await linkFor(await mkBooking());
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, mut.SYSTEM));
    const bodies: string[] = [];
    let i = 0;
    for (const token of ["A".repeat(43), other.token, expired.token, revoked.token, "short"]) {
      const res = await rate(token, { rating: "5" }, `10.9.0.${++i}`);
      expect(res.status).toBe(410);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).not.toMatch(/Polar|HomeStory/);
    expect(await feedbackRows()).toHaveLength(0);
    expect((await rate(good.token, { rating: "5" })).status).toBe(303);
    // the page of a dead link renders the same words
    const r = await L.openLinkPage(revoked.token, "feedback");
    expect(r.ok).toBe(false);
  });

  it("rejects a rating outside 1–5, drops the honeypot, limits repeated posts", async () => {
    const l = await linkFor(await mkBooking());
    expect((await rate(l.token, { rating: "0" })).status).toBe(400);
    expect((await rate(l.token, { rating: "6" })).status).toBe(400);
    expect((await rate(l.token, { rating: "abc" })).status).toBe(400);
    const bot = await rate(l.token, { rating: "1", website: "http://spam" });
    expect(bot.status).toBe(303);
    expect(await feedbackRows()).toHaveLength(0);
    let last = 0;
    for (let k = 0; k < 12; k++) last = (await rate(l.token, { rating: "5" }, "10.77.0.1")).status;
    expect(last).toBe(429);
  });

  it("cross-site posts are refused", async () => {
    const l = await linkFor(await mkBooking());
    const req = new Request(`https://polar.example.com/f/${l.token}/send`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" }, body: "rating=5" });
    expect((await sendRoute.POST(req, tctx(l.token))).status).toBe(403);
  });
});

describe("/f/<token>: the page", () => {
  const render = async (token: string, sent?: string) => renderToStaticMarkup(await page.default({ params: Promise.resolve({ token }), searchParams: Promise.resolve({ sent }) }));

  it("shows five star buttons that submit the form (no client JS), a honeypot and no Google link before rating", async () => {
    const l = await linkFor(await mkBooking());
    await settings.setSetting("polar.reviewUrl", "https://g.page/r/polar-test/review");
    const html = await render(l.token);
    expect((html.match(/<button[^>]*type="submit"[^>]*name="rating"/g) ?? []).length).toBe(5);
    expect(html).toContain(`action="/f/${l.token}/send"`);
    expect(html).toContain('name="website"');
    expect(html).not.toContain("g.page");
    expect(html).not.toContain("<script");
    expect(html).toContain("Марина");
    expect(html).not.toContain("Петрова");
  });

  it("after ANY rating (1 and 5) shows thanks and the Google link; no link when the business has no URL", async () => {
    await settings.setSetting("polar.reviewUrl", "https://g.page/r/polar-test/review");
    for (const rating of ["1", "5"]) {
      const l = await linkFor(await mkBooking());
      await rate(l.token, { rating }, `10.2.0.${rating}`);
      const html = await render(l.token, "send");
      expect(html).toContain("Оставить отзыв в Google");
      expect(html).toContain('href="https://g.page/r/polar-test/review"');
      expect(html).toContain('rel="noopener noreferrer"');
    }
    await settings.setSetting("polar.reviewUrl", "");
    settings.clearSettingsCache();
    const l2 = await linkFor(await mkBooking());
    await rate(l2.token, { rating: "5" }, "10.2.0.9");
    const html = await render(l2.token, "send");
    expect(html).toMatch(/спасибо/i);
    expect(html).not.toContain("Google");
  });

  it("never turns a non-http setting into a link", async () => {
    await settings.setSetting("polar.reviewUrl", "javascript:alert(1)");
    settings.clearSettingsCache();
    const l = await linkFor(await mkBooking());
    await rate(l.token, { rating: "5" }, "10.3.0.1");
    expect(await render(l.token, "send")).not.toContain("javascript:");
  });

  it("a returning client sees the saved answer, and an order link says «заказ»", async () => {
    const o = await mkOrder();
    const l = await mut.withTx((tx) => FB.issueFeedbackLink(tx, { ref: { type: "order", id: o.id }, contactId, business: "homestory", actor: mut.SYSTEM }));
    await rate(l.token, { rating: "4", text: "Красивые шторы", publicOk: "on" }, "10.4.0.1");
    const html = await render(l.token);
    expect(html).toContain("Красивые шторы");
    expect(html).toContain("заказ");
    expect(html).toMatch(/name="publicOk"[^>]*checked/);
    expect((await feedbackRows())[0]).toMatchObject({ source: "order", business: "homestory" });
  });
});

describe("process 36: ask for a rating", () => {
  it("a Polar visit closed 4 h ago → one «К отправке» task with a /f link; a second sweep creates nothing", async () => {
    const b = await mkBooking({ endsAt: new Date(NOON.getTime() - 4 * H) });
    expect(await sweep(NOON)).toBeGreaterThanOrEqual(1);
    const t = await outbox();
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ business: "polar", contactId, refKey: `rule:feedback_ask:booking:${b}` });
    expect(t[0].draft).toMatch(/^Марина, спасибо/);
    expect(t[0].draft).toMatch(/https:\/\/polar\.example\.com\/f\/[A-Za-z0-9_-]{43}/);
    expect(t[0].draft).not.toContain("Google");
    const links = await D().select().from(S().clientLinks);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ purpose: "feedback", refType: "booking", refId: b, business: "polar", contactId });
    await sweep(new Date(NOON.getTime() + 10 * 60_000));
    await sweep(new Date(NOON.getTime() + 20 * 60_000));
    expect(await outbox()).toHaveLength(1);
    expect(await D().select().from(S().clientLinks)).toHaveLength(1);
    // the issued link really works
    const res = await rate(tokenOf(t[0].draft!), { rating: "5" }, "10.5.0.1");
    expect(res.status).toBe(303);
  });

  it("nothing before N hours, nothing for a visit that did not happen", async () => {
    await mkBooking({ endsAt: new Date(NOON.getTime() - 1 * H) });
    await mkBooking({ endsAt: new Date(NOON.getTime() - 5 * H), status: "no_show" });
    await mkBooking({ endsAt: new Date(NOON.getTime() - 5 * H), status: "booked" });
    await sweep(NOON);
    expect(await outbox()).toHaveLength(0);
  });

  it("never at night (21:00–09:00 Riga): waits and goes out in the morning", async () => {
    await mkBooking({ endsAt: new Date("2026-11-20T17:30:00Z") }); // 19:30 Riga
    await sweep(new Date("2026-11-20T20:30:00Z")); // 22:30 Riga
    await sweep(new Date("2026-11-21T03:00:00Z")); // 05:00 Riga
    expect(await outbox()).toHaveLength(0);
    await sweep(new Date("2026-11-21T07:30:00Z")); // 09:30 Riga
    expect(await outbox()).toHaveLength(1);
  });

  it("the delay is a setting (rule param delayHours)", async () => {
    await mkBooking({ endsAt: new Date(NOON.getTime() - 2 * H) });
    await sweep(NOON);
    expect(await outbox()).toHaveLength(0);
    await E.updateRule("polar.feedback", { params: { delayHours: 1 } });
    await sweep(NOON);
    expect(await outbox()).toHaveLength(1);
  });

  it("a HomeStory order handed over 4 h ago → a task with its own text; an order not yet done → nothing", async () => {
    const o = await mkOrder("done", new Date(NOON.getTime() - 4 * H));
    await mkOrder("measure", new Date(NOON.getTime() - 4 * H));
    await sweep(NOON);
    const t = await outbox();
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ business: "homestory", refKey: `rule:feedback_ask:order:${o.id}` });
    expect(t[0].draft).toContain("HomeStory");
    expect(t[0].draft).toContain("/f/");
  });

  it("the same client is not asked again within 30 days; level 0 does nothing; level 1 is a plain reminder without a link", async () => {
    await mkBooking({ endsAt: new Date(NOON.getTime() - 4 * H) });
    await mkBooking({ endsAt: new Date(NOON.getTime() - 5 * H) });
    await sweep(NOON);
    expect(await outbox()).toHaveLength(1);
    await D().execute(sql`truncate tasks, client_links, automation_runs restart identity cascade`);
    await E.updateRule("polar.feedback", { level: 0 });
    await sweep(NOON);
    expect(await outbox()).toHaveLength(0);
    await D().execute(sql`truncate automation_runs restart identity cascade`);
    await E.updateRule("polar.feedback", { level: 1 });
    await sweep(NOON);
    const tasks = await D().select().from(S().tasks);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].draft).toBeNull();
    expect(await D().select().from(S().clientLinks)).toHaveLength(0);
    await E.updateRule("polar.feedback", { level: 3 });
  });

  it("level 4 without a connected channel falls back to the manual task", async () => {
    await E.updateRule("polar.feedback", { level: 4 });
    await mkBooking({ endsAt: new Date(NOON.getTime() - 4 * H) });
    await sweep(NOON);
    const t = await outbox();
    expect(t).toHaveLength(1);
    expect(t[0].status).not.toBe("done");
    const [run] = await D().select().from(S().automationRuns).where(eq(S().automationRuns.ruleKey, "polar.feedback"));
    expect(run.status).toBe("succeeded");
    await E.updateRule("polar.feedback", { level: 3 });
  });
});

describe("process 37: low score", () => {
  it("rating ≤3 → at once a «Позвонить» task for the responsible person with a call script, and the owner is told; ≥4 → nothing", async () => {
    const low = await linkFor(await mkBooking());
    await rate(low.token, { rating: "2", text: "Было холодно в раздевалке" }, "10.6.0.1");
    const high = await linkFor(await mkBooking());
    await rate(high.token, { rating: "4" }, "10.6.0.2");
    const ok = await linkFor(await mkBooking());
    await rate(ok.token, { rating: "5" }, "10.6.0.3");
    await E.drainEngine();
    const tasks = await callTasks();
    expect(tasks).toHaveLength(1);
    const [f] = await D().select().from(S().feedback).where(eq(S().feedback.rating, 2));
    expect(tasks[0]).toMatchObject({ refKey: `rule:feedback_low:${f.id}`, assigneeId: ownerId, contactId, priority: "high", subjectType: "feedback", subjectId: f.id });
    expect(tasks[0].title).toContain("Позвонить");
    expect(tasks[0].description).toContain("Здравствуйте, Марина!");
    expect(tasks[0].description).toContain("Было холодно в раздевалке");
    expect(tasks[0].description).toContain("Polar Recovery Club");
    expect(tasks[0].draft).toBeNull(); // a call, not an outgoing message
    expect((await D().select().from(S().feedback).where(eq(S().feedback.id, f.id)))[0].taskId).toBe(tasks[0].id);
    expect(await D().select().from(S().tasks).where(eq(S().tasks.kind, "outbox"))).toHaveLength(0);
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, ownerId));
    // the owner is the assignee here: the «assigned» notification of the task is his; with another assignee a separate «Низкая оценка» one is written
    expect(notes.some((x) => x.entityType === "task" && x.title.includes("Позвонить"))).toBe(true);
  });

  it("is idempotent: changing the low answer or draining again never makes a second task; going up → the call task stays untouched", async () => {
    const l = await linkFor(await mkBooking());
    await rate(l.token, { rating: "1" }, "10.7.0.1");
    await E.drainEngine();
    await rate(l.token, { rating: "2", text: "ещё хуже" }, "10.7.0.1");
    await E.drainEngine();
    await E.drainEngine();
    expect(await callTasks()).toHaveLength(1);
    await rate(l.token, { rating: "5" }, "10.7.0.1");
    await E.drainEngine();
    expect(await callTasks()).toHaveLength(1);
    const runs = await D().select().from(S().automationRuns).where(eq(S().automationRuns.ruleKey, "feedback.low_score"));
    expect(runs.filter((r) => r.status === "succeeded")).toHaveLength(1);
  });

  it("a HomeStory order's low score goes to the deal owner", async () => {
    const [deal] = await D().insert(S().deals).values({ title: "Шторы", business: "homestory", contactId, stage: "won", ownerId: smmId } as never).returning();
    const o = await mkOrder();
    await D().update(S().orders).set({ dealId: deal.id }).where(eq(S().orders.id, o.id));
    const l = await mut.withTx((tx) => FB.issueFeedbackLink(tx, { ref: { type: "order", id: o.id }, contactId, business: "homestory", actor: mut.SYSTEM }));
    await rate(l.token, { rating: "3" }, "10.8.0.1");
    await E.drainEngine();
    const [t] = await callTasks();
    expect(t).toMatchObject({ assigneeId: smmId, orderId: o.id, business: "homestory" });
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, ownerId));
    expect(notes.some((x) => x.entityType === "feedback")).toBe(true); // owner hears about it as well
  });

  it("level 0 («Вручную») creates nothing", async () => {
    await E.updateRule("feedback.low_score", { level: 0 });
    const l = await linkFor(await mkBooking());
    await rate(l.token, { rating: "1" }, "10.9.1.1");
    await E.drainEngine();
    expect(await callTasks()).toHaveLength(0);
    await E.updateRule("feedback.low_score", { level: 4 });
  });
});

describe("card actions", () => {
  const ownerActor = () => ({ kind: "user" as const, id: ownerId });
  async function row(over: Partial<{ rating: number; text: string; publicOk: boolean }> = {}) {
    return mut.withTx((tx) => FB.createManual(tx, { business: "polar", contactId, rating: over.rating ?? 4, text: over.text ?? "Отличная сауна, спасибо!", publicOk: over.publicOk ?? false }, ownerActor()));
  }

  it("manual feedback emits the event and appears in the list", async () => {
    const f = await row({ rating: 5 });
    expect(f).toMatchObject({ source: "manual", status: "new", linkId: null });
    expect((await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "feedback.received")))[0].payload).toMatchObject({ channel: "manual", rating: 5 });
    await expect(mut.withTx((tx) => FB.createManual(tx, { business: "polar", rating: 9 }, ownerActor()))).rejects.toThrow();
  });

  it("status: who handled and when; back to «Новый» clears it", async () => {
    const f = await row();
    const r = await mut.withTx((tx) => FB.setStatus(tx, f.id, "in_progress", ownerActor()));
    expect(r).toMatchObject({ status: "in_progress", handledBy: ownerId });
    expect(r.handledAt).toBeTruthy();
    const back = await mut.withTx((tx) => FB.setStatus(tx, f.id, "new", ownerActor()));
    expect(back).toMatchObject({ status: "new", handledBy: null, handledAt: null });
    const audit = await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityType, "feedback"), eq(S().auditLog.entityId, f.id)));
    expect(audit.length).toBeGreaterThanOrEqual(3);
  });

  it("«Создать задачу» makes one linked task (a second press returns it); tags are normalised", async () => {
    const f = await row({ rating: 2, text: "Долго ждали" });
    const a = await mut.withTx((tx) => FB.createTaskFor(tx, f.id, ownerActor()));
    const b = await mut.withTx((tx) => FB.createTaskFor(tx, f.id, ownerActor()));
    expect(a.existing).toBe(false);
    expect(b).toMatchObject({ existing: true, taskId: a.taskId });
    expect(await D().select().from(S().tasks)).toHaveLength(1);
    const [t] = await D().select().from(S().tasks);
    expect(t).toMatchObject({ assigneeId: ownerId, subjectType: "feedback", subjectId: f.id, contactId });
    const tg = await mut.withTx((tx) => FB.setTags(tx, f.id, [" Сервис ", "сервис", "Цена  выше", ""], ownerActor()));
    expect(tg.tags).toEqual(["сервис", "цена выше"]);
  });

  it("«Идея в лабораторию» makes an idea with source «отзыв»", async () => {
    const f = await row({ rating: 3, text: "Хотелось бы больше полотенец" });
    const a = await mut.withTx((tx) => FB.createIdeaFor(tx, f.id, ownerActor()));
    const again = await mut.withTx((tx) => FB.createIdeaFor(tx, f.id, ownerActor()));
    expect(again).toMatchObject({ existing: true, itemId: a.itemId });
    const [idea] = await D().select().from(S().labItems).where(eq(S().labItems.id, a.itemId));
    expect(idea).toMatchObject({ kind: "idea", business: "polar" });
    expect(idea.title).toContain("полотенец");
    expect(idea.data).toMatchObject({ source_kind: "feedback", source_ref: `feedback:${f.id}` });
  });

  it("«Взять в контент» only with the client's permission and a text; the draft quotes the first name only", async () => {
    const no = await row({ publicOk: false });
    await expect(mut.withTx((tx) => FB.createPostDraftFor(tx, no.id, ownerActor()))).rejects.toMatchObject({ httpStatus: 403 });
    const empty = await row({ publicOk: true, text: "" });
    await expect(mut.withTx((tx) => FB.createPostDraftFor(tx, empty.id, ownerActor()))).rejects.toThrow(/нет текста/);
    const f = await row({ publicOk: true, text: "Лучшая сауна в Риге!" });
    const a = await mut.withTx((tx) => FB.createPostDraftFor(tx, f.id, ownerActor()));
    const again = await mut.withTx((tx) => FB.createPostDraftFor(tx, f.id, ownerActor()));
    expect(again).toMatchObject({ existing: true, postId: a.postId });
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, a.postId));
    expect(p).toMatchObject({ status: "draft", business: "polar", format: "post" });
    expect(p.caption).toContain("«Лучшая сауна в Риге!»");
    expect(p.caption).toContain("— Марина, гость Polar");
    expect(p.caption).not.toContain("Петрова");
    expect(await D().select().from(S().posts)).toHaveLength(1);
  });
});

describe("list, statistics, access", () => {
  async function seed() {
    const mkAt = async (business: "polar" | "homestory", rating: number, daysAgo: number, status: "new" | "closed" = "new") => {
      const [r] = await D().insert(S().feedback).values({ business, rating, status, text: `t${rating}`, createdAt: new Date(NOON.getTime() - daysAgo * DAY) }).returning();
      return r;
    };
    await mkAt("polar", 5, 1); await mkAt("polar", 4, 2); await mkAt("polar", 2, 3); await mkAt("polar", 1, 40, "closed"); await mkAt("homestory", 3, 1); await mkAt("homestory", 5, 5);
  }

  it("average and share of bad ones over the period and business; rating and status filters narrow the list only", async () => {
    await seed();
    const owner = await session(ownerId);
    const all = FB.parseFilters({ period: "30" });
    const st = await FB.feedbackStats(owner, all, NOON);
    expect(st).toMatchObject({ count: 5, lowCount: 2, lowShare: 40, byRating: [0, 1, 1, 1, 2] });
    expect(st.avg).toBe(3.8); // (5+4+2+3+5)/5
    const polar = await FB.feedbackStats(owner, FB.parseFilters({ business: "polar", period: "30" }), NOON);
    expect(polar).toMatchObject({ count: 3, lowShare: 33 });
    const everything = await FB.feedbackStats(owner, FB.parseFilters({ period: "all" }), NOON);
    expect(everything.count).toBe(6);
    const low = await FB.listFeedback(owner, FB.parseFilters({ rating: "low", period: "30" }), NOON);
    expect(low.map((r) => r.rating).sort()).toEqual([2, 3]);
    expect((await FB.listFeedback(owner, FB.parseFilters({ rating: "high", status: "closed", period: "all" }), NOON))).toHaveLength(0);
    expect((await FB.listFeedback(owner, FB.parseFilters({ status: "closed", period: "all" }), NOON)).map((r) => r.rating)).toEqual([1]);
    const custom = FB.parseFilters({ from: "2026-11-18", to: "2026-11-19" });
    expect(custom.period).toBe("custom");
    expect((await FB.listFeedback(owner, custom, NOON)).map((r) => r.rating).sort()).toEqual([3, 4, 5]); // 18–19 Nov inclusive
    expect((await FB.feedbackStats(owner, FB.parseFilters({ period: "7", business: "polar" }), new Date("2027-01-01T00:00:00Z"))).count).toBe(0);
  });

  it("unknown filter values fall back to the default", () => {
    expect(FB.parseFilters({ business: "x", rating: "9", status: "?", period: "zzz", from: "bad" })).toEqual({ business: "", rating: "", status: "", period: "30", from: "", to: "" });
  });

  it("everyone sees only the feedback of their own businesses; writing is for the owner and the SMM, not a viewer or a master", async () => {
    await seed();
    const viewer = await session(viewerId), master = await session(masterId), smm = await session(smmId), owner = await session(ownerId);
    const f = FB.parseFilters({ period: "all" });
    expect((await FB.listFeedback(viewer, f, NOON)).every((r) => r.business === "polar")).toBe(true);
    expect((await FB.listFeedback(master, f, NOON)).every((r) => r.business === "homestory")).toBe(true);
    expect((await FB.listFeedback(master, { ...f, business: "polar" }, NOON)).every((r) => r.business === "homestory")).toBe(true); // a foreign business filter is ignored
    expect(await FB.feedbackStats(viewer, f, NOON)).toMatchObject({ count: 4 });
    expect(FB.canWriteFeedback(owner, "polar")).toBe(true);
    expect(FB.canWriteFeedback(smm, "homestory")).toBe(true);
    expect(FB.canWriteFeedback(viewer, "polar")).toBe(false);
    expect(FB.canWriteFeedback(master, "homestory")).toBe(false);
    expect(FB.canReadFeedback(master, "polar")).toBe(false);
    const polarRow = (await FB.listFeedback(owner, { ...f, business: "polar" }, NOON))[0];
    expect(await FB.loadCard(master, polarRow.id)).toBeNull();
    expect((await FB.loadCard(viewer, polarRow.id))?.row.id).toBe(polarRow.id);
  });

  it("the entity registry knows `feedback` (history, comments, chips)", async () => {
    const { entityRef } = await import("@/lib/entities");
    const f = await mut.withTx((tx) => FB.createManual(tx, { business: "polar", rating: 4, text: "Хорошо" }, mut.SYSTEM));
    expect(await entityRef("feedback", f.id)).toMatchObject({ type: "feedback", label: "Отзыв", href: `/feedback?open=${f.id}`, business: "polar" });
  });
});

describe("pure helpers", () => {
  it("quiet hours wrap midnight; urls are http(s) only", async () => {
    const T = await import("@/lib/feedback/types");
    expect([8, 9, 12, 20, 21, 23, 0].map((h) => T.isQuietHour(h))).toEqual([true, false, false, false, true, true, true]);
    expect(T.safeHttpUrl("https://g.page/r/x")).toBe("https://g.page/r/x");
    expect(T.safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(T.safeHttpUrl("data:text/html,x")).toBeNull();
    expect(T.safeHttpUrl("")).toBeNull();
    expect(T.isLow(3)).toBe(true);
    expect(T.isLow(4)).toBe(false);
  });
});
