import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.ALTEGIO_PARTNER_TOKEN = "T";
process.env.ALTEGIO_COMPANY_ID = "1";
process.env.ALTEGIO_BASE_URL = "https://altegio.test/api/v1";
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let bk: typeof import("@/lib/crm/bookings");
let ps: typeof import("@/lib/crm/passes");
let ev: typeof import("@/lib/crm/events");
let st: typeof import("@/lib/settings");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  bk = await import("@/lib/crm/bookings");
  ps = await import("@/lib/crm/passes");
  ev = await import("@/lib/crm/events");
  st = await import("@/lib/settings");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(() => { st.clearSettingsCache(); ev.clearHandlers(); });

const D = () => dbm.db();
const S = () => dbm.schema;
let n = 0;
async function contact(name = "Гость") {
  n++;
  const [c] = await D().insert(S().contacts).values({ name: `${name} ${n}`, phone: `+3712100${String(n).padStart(4, "0")}`, businesses: ["polar"] }).returning();
  return c;
}
/** Riga wall time of a future day (a Wednesday far enough ahead, so "past" never triggers). */
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+02:00`); // winter: Riga = UTC+2
const D1 = "2030-01-16"; // Wednesday
const day = (i: number) => new Date(Date.UTC(2032, 0, 1 + i)).toISOString().slice(0, 10);
const base = (contactId: string, over: Record<string, unknown> = {}) => ({
  contactId, serviceKey: "cold", startsAt: at(D1, "10:00"), guests: 1, payMode: "onsite" as const, acknowledge: [] as string[], ...over,
});

describe("C2 manual booking", () => {
  it("creates m_<uuid>, origin manual, with activity and booking_created event", async () => {
    const seen: string[] = [];
    ev.on("booking_created", (p) => { seen.push(p.bookingId); });
    const c = await contact();
    const r = await bk.createManualBooking(base(c.id, { note: "боится холода" }));
    expect(r.booking!.id).toMatch(/^m_[0-9a-f-]{36}$/);
    expect(r.booking!.origin).toBe("manual");
    expect(r.booking!.endsAt!.getTime() - r.booking!.startsAt.getTime()).toBe(60 * 60_000);
    expect(r.booking!.isFirstVisit).toBe(true);
    expect(seen).toEqual([r.booking!.id]);
    const acts = await D().select().from(S().activities).where(eq(S().activities.contactId, c.id));
    expect(acts.some((a) => a.kind === "visit" && a.text.startsWith("Запись:"))).toBe(true);
  });

  it("double submit with the same clientId creates one booking", async () => {
    const c = await contact();
    const clientId = crypto.randomUUID();
    const a = await bk.createManualBooking(base(c.id, { clientId, startsAt: at(D1, "12:00") }));
    const b = await bk.createManualBooking(base(c.id, { clientId, startsAt: at(D1, "12:00") }));
    expect(b.duplicate).toBe(true);
    expect(b.booking!.id).toBe(a.booking!.id);
  });

  it("capacity counts only overlapping bookings of the same resource and needs acknowledgement", async () => {
    const c1 = await contact(), c2 = await contact(), c3 = await contact();
    await bk.createManualBooking(base(c1.id, { startsAt: at(D1, "14:00") }));
    // another resource at the same time: no warning
    const ok = await bk.createManualBooking(base(c2.id, { serviceKey: "sauna", startsAt: at(D1, "14:00") }));
    expect(ok.warnings).toEqual([]);
    // adjacent (15:00-16:00) does not overlap 14:00-15:00
    const adj = await bk.createManualBooking(base(c2.id, { startsAt: at(D1, "15:00") }));
    expect(adj.warnings.find((w) => w.code === "capacity")).toBeUndefined();
    // overlapping 14:30 on the same resource: warning, refused without acknowledgement
    await expect(bk.createManualBooking(base(c3.id, { startsAt: at(D1, "14:30") }))).rejects.toMatchObject({ status: 409 });
    const dry = await bk.createManualBooking(base(c3.id, { startsAt: at(D1, "14:30"), dryRun: true }));
    expect(dry.warnings.map((w) => w.code)).toContain("capacity");
    const forced = await bk.createManualBooking(base(c3.id, { startsAt: at(D1, "14:30"), acknowledge: ["capacity"] }));
    expect(forced.booking).not.toBeNull();
  });

  it("warns outside working hours", async () => {
    const c = await contact();
    const dry = await bk.createManualBooking(base(c.id, { startsAt: at(D1, "06:30"), dryRun: true }));
    expect(dry.warnings.map((w) => w.code)).toContain("hours");
    const late = await bk.createManualBooking(base(c.id, { startsAt: at(D1, "21:30"), dryRun: true }));
    expect(late.warnings.map((w) => w.code)).toContain("hours"); // 21:30-22:30 ends after 22:00
  });

  it("new contact by phone reuses an existing one (no duplicate)", async () => {
    const c = await contact("Старый");
    const r = await bk.createManualBooking({ ...base(c.id), contactId: undefined, newContact: { name: "Другое имя", phone: c.phone! }, startsAt: at(D1, "16:00") });
    expect(r.booking!.contactId).toBe(c.id);
    await expect(bk.createManualBooking({ ...base(c.id), contactId: undefined, newContact: { name: "X", phone: "abc" } })).rejects.toThrow(/Телефон/);
  });

  it("paid at creation records one payment linked to the booking", async () => {
    const c = await contact();
    const r = await bk.createManualBooking(base(c.id, { payMode: "paid", amountCents: 2500, startsAt: at(D1, "18:00") }));
    const pay = await D().select().from(S().payments).where(eq(S().payments.bookingId, r.booking!.id));
    expect(pay).toHaveLength(1);
    expect(pay[0].amount).toBe("25.00");
    await expect(bk.createManualBooking(base(c.id, { payMode: "paid", amountCents: 0 }))).rejects.toThrow(/сумму/);
  });
});

describe("C3 visit statuses", () => {
  it("attend -> no_show -> cancel chain keeps contact stats right and never doubles with Altegio", async () => {
    const noShow: string[] = [];
    ev.on("booking_no_show", (p) => { noShow.push(p.bookingId); });
    const c = await contact();
    // an Altegio visit for the same contact (attended, 30 EUR, no payment) — counted once
    await D().insert(S().bookings).values({ id: "alt-1", startsAt: new Date(Date.now() - 5 * 86_400_000), origin: "altegio", status: "attended", amount: "30.00", contactId: c.id, serviceTitle: "Купель" });
    const a = (await bk.createManualBooking(base(c.id, { startsAt: at(day(1), "10:00") }))).booking!;
    const b = (await bk.createManualBooking(base(c.id, { startsAt: at(day(2), "10:00") }))).booking!;
    const d = (await bk.createManualBooking(base(c.id, { startsAt: at(day(3), "10:00") }))).booking!;

    const r1 = await bk.bookingAction(a.id, { action: "attend", payment: { amountCents: 2500, method: "card" } });
    expect(r1.booking.status).toBe("attended");
    expect(r1.booking.isFirstVisit).toBe(false); // Altegio visit exists already
    let [row] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(row.visits).toBe(2);
    expect(Number(row.ltv)).toBe(55); // 30 (Altegio, no payment) + 25 payment

    await bk.bookingAction(b.id, { action: "no_show" });
    expect(noShow).toEqual([b.id]);
    await bk.bookingAction(d.id, { action: "cancel", reason: "заболел" });
    [row] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(row.visits).toBe(2);
    expect(Number(row.ltv)).toBe(55);

    // repeating "attend" is refused and the payment is not duplicated
    await expect(bk.bookingAction(a.id, { action: "attend", payment: { amountCents: 2500 } })).rejects.toMatchObject({ status: 409 });
    const pays = await D().select().from(S().payments).where(eq(S().payments.contactId, c.id));
    expect(pays).toHaveLength(1);

    // undo the mistaken attendance
    await bk.bookingAction(a.id, { action: "restore" });
    [row] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(row.visits).toBe(1);
  });

  it("the first attended visit is marked isFirstVisit", async () => {
    const c = await contact();
    const x = (await bk.createManualBooking(base(c.id, { startsAt: at(day(4), "11:00") }))).booking!;
    const r = await bk.bookingAction(x.id, { action: "attend" });
    expect(r.booking.isFirstVisit).toBe(true);
  });

  it("reschedule logs an activity, re-checks capacity and emits booking_created again", async () => {
    const seen: string[] = [];
    ev.on("booking_created", (p) => { seen.push(p.bookingId); });
    const c = await contact();
    const x = (await bk.createManualBooking(base(c.id, { startsAt: at(day(5), "09:00") }))).booking!;
    const moved = await bk.bookingAction(x.id, { action: "reschedule", startsAt: at(day(6), "09:00") });
    expect(moved.booking.startsAt.toISOString()).toBe(at(day(6), "09:00").toISOString());
    expect(seen).toEqual([x.id, x.id]);
    const conf = await bk.bookingConfirmation(x.id);
    expect(conf!.refKey).toBe(`booking:${x.id}:${at(day(6), "09:00").toISOString()}`);
    expect(conf!.text).toContain(day(6).slice(8, 10) + "." + day(6).slice(5, 7));
    const acts = await D().select().from(S().activities).where(eq(S().activities.contactId, c.id));
    expect(acts.some((a) => a.text.startsWith("Запись перенесена"))).toBe(true);
  });

  it("Altegio bookings are read-only", async () => {
    await D().insert(S().bookings).values({ id: "alt-ro", startsAt: new Date(), origin: "altegio", status: "booked" });
    await expect(bk.bookingAction("alt-ro", { action: "no_show" })).rejects.toMatchObject({ status: 409 });
  });

  it("lapsed guests are counted from bookings, not from contacts.visits", async () => {
    const c = await contact("Давно");
    const old = (d: number) => new Date(Date.now() - d * 86_400_000);
    await D().insert(S().bookings).values([
      { id: "lp1", startsAt: old(80), origin: "altegio", status: "attended", contactId: c.id },
      { id: "lp2", startsAt: old(60), origin: "altegio", status: "attended", contactId: c.id },
    ]);
    // contacts.visits is stale (0): the list must still find the guest
    await D().update(S().contacts).set({ visits: 0 }).where(eq(S().contacts.id, c.id));
    const list = await bk.lapsedGuests(20);
    expect(list.find((x) => x.id === c.id)?.visits).toBe(2);
  });
});

describe("C3/F6 sync does not touch manual bookings", () => {
  it("a repeated Altegio sync leaves a manual booking intact (even on id collision)", async () => {
    const sync = await import("@/lib/sync");
    const c = await contact();
    const m = (await bk.createManualBooking(base(c.id, { startsAt: at(D1, "19:00"), guests: 2, acknowledge: ["capacity"] }))).booking!;
    const rec = { id: 4242, datetime: new Date(Date.now() - 86400_000).toISOString(), attendance: 1, deleted: false, services: [{ title: "Купель", cost_to_pay: 20 }], client: { id: 5, name: "Alt", phone: "+37120009999" } };
    sync.setSyncFetch((async () => new Response(JSON.stringify({ success: true, data: [rec] }))) as typeof fetch);
    await sync.syncAltegio(30, 14);
    await sync.syncAltegio(30, 14);
    const [after] = await D().select().from(S().bookings).where(eq(S().bookings.id, m.id));
    expect(after.status).toBe("booked");
    expect(after.guests).toBe(2);
    expect(after.origin).toBe("manual");
    // same id arrives from Altegio as deleted -> still not cancelled
    await D().update(S().bookings).set({ origin: "manual", status: "booked" }).where(eq(S().bookings.id, "4242"));
    sync.setSyncFetch((async () => new Response(JSON.stringify({ success: true, data: [{ ...rec, deleted: true }] }))) as typeof fetch);
    await sync.syncAltegio(30, 14);
    const [again] = await D().select().from(S().bookings).where(eq(S().bookings.id, "4242"));
    expect(again.status).toBe("booked");
  });
});

describe("P2 fixes", () => {
  it("two simultaneous bookings on a one-session pass: exactly one succeeds", async () => {
    const c = await contact();
    const { pass } = await ps.sellPass({ contactId: c.id, title: "Один сеанс", sessions: 1, validUntil: "2035-12-31" });
    const mk = (i: number) => bk.createManualBooking(base(c.id, { payMode: "pass", passId: pass.id, startsAt: at(day(40 + i), "10:00"), clientId: crypto.randomUUID() }));
    const res = await Promise.allSettled([mk(0), mk(1), mk(2)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = res.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected).toHaveLength(2);
    expect(String(rejected[0].reason.message)).toMatch(/не осталось сеансов/);
    const rows = await D().select().from(S().bookings).where(eq(S().bookings.passId, pass.id));
    expect(rows).toHaveLength(1);
  });

  it("«Пришёл» with payment again after the first payment was voided creates a new payment", async () => {
    const c = await contact();
    const { booking } = await bk.createManualBooking(base(c.id, { startsAt: at(day(60), "11:00") }));
    const pay = await import("@/lib/crm/payments");
    const r1 = await bk.bookingAction(booking!.id, { action: "attend", payment: { amountCents: 2500 } });
    expect(r1.notes[0]).toMatch(/Оплата/);
    await bk.bookingAction(booking!.id, { action: "restore" });
    const [p1] = await D().select().from(S().payments).where(eq(S().payments.bookingId, booking!.id));
    await pay.voidPayment(p1.id, { reason: "ошибка" });
    const r2 = await bk.bookingAction(booking!.id, { action: "attend", payment: { amountCents: 2500 } });
    expect(r2.notes[0]).toMatch(/Оплата 25/);
    const all = await D().select().from(S().payments).where(eq(S().payments.bookingId, booking!.id));
    expect(all).toHaveLength(2);
    expect(all.filter((p) => !p.voidedAt)).toHaveLength(1);
  });

  it("tomorrowInWindow lands inside 09–20 Riga", async () => {
    const { tomorrowInWindow } = await import("@/lib/time");
    // 22:30 Riga (20:30Z in winter) -> tomorrow 09:00 Riga (07:00Z)
    expect(tomorrowInWindow(new Date("2030-01-16T20:30:00Z")).toISOString()).toBe("2030-01-17T07:00:00.000Z");
    // 14:15 Riga -> same time tomorrow
    expect(tomorrowInWindow(new Date("2030-01-16T12:15:00Z")).toISOString()).toBe("2030-01-17T12:15:00.000Z");
    // 06:00 Riga -> tomorrow 09:00
    expect(tomorrowInWindow(new Date("2030-01-16T04:00:00Z")).toISOString()).toBe("2030-01-17T07:00:00.000Z");
  });
});

describe("C5 passes", () => {
  it("sale creates a payment, remaining is computed, cancelling a booking gives the session back", async () => {
    const c = await contact();
    const { pass } = await ps.sellPass({ id: crypto.randomUUID(), contactId: c.id, typeKey: "p5", validUntil: "2030-12-31", priceCents: 10000, paidCents: 10000, method: "card" });
    expect(pass.total).toBe(5);
    expect(pass.remaining).toBe(5);
    expect(pass.paidCents).toBe(10000);
    expect(pass.validUntil).toBe("2030-12-31");
    const dflt = await ps.sellPass({ contactId: c.id, typeKey: "p10" });
    expect(dflt.pass.validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(dflt.pass.daysLeft).toBe(90);
    const pays = await D().select().from(S().payments).where(eq(S().payments.passId, pass.id));
    expect(pays).toHaveLength(1);

    const soon = (i: number) => at(`2030-02-0${i}`, "10:00");
    const b1 = (await bk.createManualBooking(base(c.id, { payMode: "pass", passId: pass.id, startsAt: soon(1) }))).booking!;
    expect((await ps.getPassView(pass.id))!.remaining).toBe(4);
    await bk.bookingAction(b1.id, { action: "attend" });
    expect((await ps.getPassView(pass.id))!.remaining).toBe(4);
    const b2 = (await bk.createManualBooking(base(c.id, { payMode: "pass", passId: pass.id, startsAt: soon(2) }))).booking!;
    expect((await ps.getPassView(pass.id))!.remaining).toBe(3);
    await bk.bookingAction(b2.id, { action: "cancel" });
    expect((await ps.getPassView(pass.id))!.remaining).toBe(4); // returned without manual edits
    // pass payment must not be double counted as ltv by attending a pass booking
    const [row] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(Number(row.ltv)).toBe(100);
  });

  it("refuses a session beyond the balance and an expired pass with a readable message", async () => {
    const c = await contact();
    const { pass } = await ps.sellPass({ contactId: c.id, title: "Два сеанса", sessions: 2, validUntil: "2030-12-31" });
    await bk.createManualBooking(base(c.id, { payMode: "pass", passId: pass.id, startsAt: at("2030-03-04", "10:00") }));
    await bk.createManualBooking(base(c.id, { payMode: "pass", passId: pass.id, startsAt: at("2030-03-05", "10:00") }));
    await expect(bk.createManualBooking(base(c.id, { payMode: "pass", passId: pass.id, startsAt: at("2030-03-06", "10:00") }))).rejects.toThrow(/не осталось сеансов/);
    const short = await ps.sellPass({ contactId: c.id, title: "Короткий", sessions: 5, validUntil: "2030-03-01" });
    await expect(bk.createManualBooking(base(c.id, { payMode: "pass", passId: short.pass.id, startsAt: at("2030-03-10", "10:00") }))).rejects.toThrow(/действует до 01\.03\.2030/);
    // someone else's pass
    const other = await contact();
    await expect(bk.createManualBooking(base(other.id, { payMode: "pass", passId: pass.id }))).rejects.toThrow(/другому клиенту/);
  });

  it("status rules: ending, used, expired; extension; double click sale", async () => {
    const t = new Date();
    expect(ps.passStatus({ stored: "active", total: 10, remaining: 1, validUntil: null }, t)).toBe("ending");
    expect(ps.passStatus({ stored: "active", total: 10, remaining: 0, validUntil: null }, t)).toBe("used");
    expect(ps.passStatus({ stored: "active", total: 10, remaining: 8, validUntil: "2020-01-01" }, t)).toBe("expired");
    expect(ps.passStatus({ stored: "active", total: 10, remaining: 8, validUntil: new Date(t.getTime() + 10 * 86_400_000).toISOString().slice(0, 10) }, t)).toBe("ending");
    expect(ps.passStatus({ stored: "active", total: 10, remaining: 8, validUntil: new Date(t.getTime() + 60 * 86_400_000).toISOString().slice(0, 10) }, t)).toBe("active");

    const c = await contact();
    const id = crypto.randomUUID();
    const a = await ps.sellPass({ id, contactId: c.id, title: "Тест", sessions: 3, validUntil: "2030-05-01", paidCents: 500 });
    const b = await ps.sellPass({ id, contactId: c.id, title: "Тест", sessions: 3, validUntil: "2030-05-01", paidCents: 500 });
    expect(b.duplicate).toBe(true);
    expect(a.pass.id).toBe(b.pass.id);
    expect((await D().select().from(S().payments).where(eq(S().payments.passId, id)))).toHaveLength(1);
    await expect(ps.extendPass({ id, validUntil: "2030-04-01" })).rejects.toThrow(/позже текущей/);
    const ext = await ps.extendPass({ id, validUntil: "2030-08-01", addSessions: 2 });
    expect(ext.total).toBe(5);
    expect(ext.validUntil).toBe("2030-08-01");
  });
});

describe("C2 schedule settings", () => {
  it("settings read by the form: defaults, override and confirm text", async () => {
    const cfg = await bk.polarConfig();
    expect(cfg.resources.map((r) => r.key)).toEqual(["cold", "sauna", "breath"]);
    expect(cfg.hoursConfirmed).toBe(false);
    await st.setSetting("polar.resources", [{ key: "cold", name: "Купель", capacity: 2 }]);
    expect((await bk.polarConfig()).resources[0].capacity).toBe(2);
    await st.resetSetting("polar.resources");
    expect(await bk.getConfirmText()).toContain("{имя}");
    await bk.setConfirmText("Ждём вас, {имя}!");
    expect(await bk.getConfirmText()).toBe("Ждём вас, {имя}!");
    await D().execute(sql`delete from settings where key = 'polar.confirmText'`);
  });
});

describe("C7 slot load", () => {
  it("counts booked guest-hours against open capacity for a test week", async () => {
    const c = await contact();
    const from = at("2031-03-03", "00:00"); // Monday
    await D().delete(S().bookings).where(sql`true`);
    await bk.createManualBooking(base(c.id, { startsAt: at("2031-03-03", "10:00"), serviceKey: "cold", guests: 1 }));
    await bk.createManualBooking(base(c.id, { startsAt: at("2031-03-04", "10:00"), serviceKey: "sauna", guests: 2, acknowledge: ["capacity"] }));
    const r = await bk.slotLoad(from, 7);
    // 7 days * 14 h * 3 resources (capacity 1) = 294; booked: 1h*1 + 1h*2 = 3
    expect(r.capacity).toBe(294);
    expect(r.booked).toBe(3);
    expect(r.pct).toBe(1);
  });
});

describe("review: price for several guests", () => {
  it("onsite expected amount and default paid amount cover all guests (same as bookings.amount)", async () => {
    await st.setSetting("polar.services", [
      { key: "cold", name: "Ледяная купель", resourceKey: "cold", durationMin: 60, price: 25 },
      { key: "sauna", name: "Сауна", resourceKey: "sauna", durationMin: 60, price: null },
      { key: "breath", name: "Дыхание", resourceKey: "breath", durationMin: 60, price: null },
    ]);
    st.clearSettingsCache();
    const c = await contact();
    const r = (await bk.createManualBooking(base(c.id, { startsAt: at("2030-02-06", "10:00"), guests: 2, acknowledge: ["capacity"] }))).booking!;
    expect(r.amount).toBe("50.00");
    expect((r.raw as { expectCents?: number }).expectCents).toBe(5000);
    const p = (await bk.createManualBooking(base(c.id, { startsAt: at("2030-02-06", "12:00"), guests: 3, payMode: "paid", acknowledge: ["capacity"] }))).booking!;
    const [pay] = await D().select().from(S().payments).where(eq(S().payments.bookingId, p.id));
    expect(pay.amount).toBe("75.00");
  });
});
