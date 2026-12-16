/** 0058: the system sends the invitation (e-mail through the business box with a mock transport; WhatsApp falls back to wa.me while no template sender exists), resend, presets applied on accept, shifts in the database. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
delete process.env.POSTMARK_TOKEN; delete process.env.EMAIL_FROM_HOMESTORY; delete process.env.EMAIL_FROM_POLAR;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let inv: typeof import("@/lib/team/invites");
let shift: typeof import("@/lib/team/shift");
let transport: typeof import("@/lib/mail/transport");
let creds: typeof import("@/lib/mail/creds");
const BOX = "home@homestory-riga.com";
const PASS = "abcdefghijklmnop";
const sent: import("@/lib/mail/transport").SmtpMessage[] = [];
let owner: { id: string };

const H = { "content-type": "application/json", "x-forwarded-for": "10.2.2.2" };
const post = async (body: Record<string, unknown>) => (await import("@/app/api/team/invites/route")).POST(new Request("https://polar.example.com/api/team/invites", { method: "POST", headers: H, body: JSON.stringify(body) }));
const accept = async (token: string, body: Record<string, unknown>) => (await import("@/app/api/invite/[token]/route")).POST(new Request(`https://polar.example.com/api/invite/${token}`, { method: "POST", headers: H, body: JSON.stringify(body) }), { params: Promise.resolve({ token }) });
const tokenOf = (url: string) => url.split("/invite/")[1];
const connect = () => creds.connectMailbox({ address: BOX, password: PASS, business: "homestory", actor: { kind: "user", id: null as unknown as string } });
const mkUser = async (email: string, over: Record<string, unknown> = {}) =>
  (await dbm.db().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role: "manager", job: "manager", passwordHash: "x", businesses: ["homestory"], ...over } as never).returning())[0];

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  auth = await import("@/lib/auth"); inv = await import("@/lib/team/invites"); shift = await import("@/lib/team/shift");
  transport = await import("@/lib/mail/transport"); creds = await import("@/lib/mail/creds");
  transport.setImapFactory(async () => ({ mailbox: false, async connect() {}, async logout() {}, async getMailboxLock() { return { release() {} }; }, async search() { return []; }, async fetchOne() { return false; } }) as never);
  transport.setSmtpFactory(async () => ({ async verify() { return true; }, async sendMail(m) { sent.push(m); return { messageId: m.messageId, accepted: [m.to] }; } }));
  (await import("@/lib/env")).resetEnvCache();
});
afterAll(async () => { transport.setImapFactory(null); transport.setSmtpFactory(null); await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); sent.length = 0;
  owner = await mkUser("gleb@t.l", { role: "owner", job: "owner", businesses: ["polar", "homestory"] });
  box.s = await auth.sessionFromUser(owner as never);
});

describe("invite by e-mail", () => {
  it("is sent through the business box with the link, in the language of the invitation", async () => {
    await connect();
    const r = await (await post({ nameHint: "Анна", job: "manager", businesses: ["homestory"], channel: "email", contact: "anna@example.com" })).json();
    expect(r.outcome).toEqual({ status: "sent", channel: "email" });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("anna@example.com");
    expect(sent[0].from.address).toBe(BOX);
    expect(sent[0].subject).toContain("HomeStory");
    expect(sent[0].text).toContain(r.url);
    expect(sent[0].text).toContain("Анна");
    expect(sent[0].text).toContain("72");
    const [row] = await dbm.db().select().from(dbm.schema.teamInvites);
    expect(row).toMatchObject({ channel: "email", contact: "anna@example.com", sendCount: 1, sendError: null });
    expect(row.sentAt).toBeInstanceOf(Date);
    // Latvian invitation → Latvian letter
    const r2 = await (await post({ nameHint: "Anna", job: "manager", businesses: ["homestory"], locale: "lv", channel: "email", contact: "anna@example.com" })).json();
    expect(sent[1].subject).toMatch(/aicina/);
    expect(sent[1].text).toContain(r2.url);
  });
  it("without a working box the invitation is still made and the owner gets the link and the reason", async () => {
    const r = await (await post({ job: "manager", businesses: ["homestory"], channel: "email", contact: "anna@example.com" })).json();
    expect(r.outcome.status).toBe("fallback");
    expect(r.outcome.reason).toMatch(/почта/);
    expect(r.url).toMatch(/\/invite\//);
    expect(sent).toHaveLength(0);
    const [row] = await dbm.db().select().from(dbm.schema.teamInvites);
    expect(row.sendError).toMatch(/почта/);
    expect(row.sendCount).toBe(0);
  });
  it("a wrong address is a fallback, not a send", async () => {
    await connect();
    const r = await (await post({ job: "manager", businesses: ["homestory"], channel: "email", contact: "not-an-email" })).json();
    expect(r.outcome.status).toBe("fallback");
    expect(sent).toHaveLength(0);
  });
  it("the plain «copy link» invitation is unchanged", async () => {
    const r = await (await post({ job: "manager", businesses: ["homestory"] })).json();
    expect(r.outcome).toEqual({ status: "link_only" });
    expect(sent).toHaveLength(0);
  });
});

describe("invite by WhatsApp", () => {
  it("falls back to a wa.me link with the text filled in while the number is not connected (no approved `team_invite`)", async () => {
    const r = await (await post({ nameHint: "Кристине", job: "admin", businesses: ["polar"], channel: "whatsapp", contact: "+371 2000 0000" })).json();
    expect(r.outcome.status).toBe("fallback");
    expect(r.outcome.channel).toBe("whatsapp");
    expect(r.outcome.waLink).toMatch(/^https:\/\/wa\.me\/37120000000\?text=/);
    expect(decodeURIComponent(r.outcome.waLink.split("text=")[1])).toContain(r.url);
    expect(r.url).toMatch(/\/invite\//); // copy-link stays
  });
  it("a bad number gives a fallback with a reason and no wa.me link", async () => {
    const r = await (await post({ job: "admin", businesses: ["polar"], channel: "whatsapp", contact: "12" })).json();
    expect(r.outcome.status).toBe("fallback");
    expect(r.outcome.waLink).toBeUndefined();
  });
});

describe("resend", () => {
  it("makes a fresh link for the same invitation: the old one dies, 72 hours start again", async () => {
    await connect();
    const first = await (await post({ nameHint: "Анна", job: "manager", businesses: ["homestory"], channel: "email", contact: "anna@example.com" })).json();
    const { POST } = await import("@/app/api/team/invites/[id]/resend/route");
    const later = new Date(Date.now() + 3600_000);
    const res = await inv.revokeInvite("00000000-0000-0000-0000-000000000000", owner.id).catch((e) => e);
    expect(res).toBeInstanceOf(Error);
    const r = await (await POST(new Request("https://polar.example.com/x", { method: "POST", headers: H, body: "{}" }), { params: Promise.resolve({ id: first.id }) })).json();
    expect(r.outcome).toEqual({ status: "sent", channel: "email" });
    expect(r.url).not.toBe(first.url);
    expect((await inv.previewInvite(tokenOf(first.url))).status).toBe("unknown");
    expect((await inv.previewInvite(tokenOf(r.url))).status).toBe("pending");
    expect(new Date(r.expiresAt).getTime()).toBeGreaterThan(later.getTime() - 3600_000 + 71 * 3600_000);
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain(r.url);
    const [row] = await dbm.db().select().from(dbm.schema.teamInvites);
    expect(row.sendCount).toBe(2);
  });
  it("an accepted or revoked invitation cannot be sent again; only the owner may", async () => {
    const first = await (await post({ job: "manager", businesses: ["homestory"] })).json();
    await inv.revokeInvite(first.id, owner.id);
    const { POST } = await import("@/app/api/team/invites/[id]/resend/route");
    const call = () => POST(new Request("https://polar.example.com/x", { method: "POST", headers: H, body: "{}" }), { params: Promise.resolve({ id: first.id }) });
    expect((await call()).status).toBe(409);
    box.s = await auth.sessionFromUser((await mkUser("m@t.l", { canFinance: true, canApprove: true, canExport: true, canHealth: true })) as never);
    expect([401, 403]).toContain((await call()).status);
  });
});

describe("preset, sections and hours travel with the invitation", () => {
  it("applied to the new person when the link is accepted", async () => {
    const body = {
      nameHint: "Кристине", job: "admin", businesses: ["polar"], preset: "admin_polar", sections: { allow: ["inbox", "bookings", "evil"] },
      shift: { mode: "own", week: { mon: ["14:00", "22:00"], tue: null }, vacations: [{ from: "2026-12-22", to: "2027-01-05" }] },
    };
    const r = await (await post(body)).json();
    const [row] = await dbm.db().select().from(dbm.schema.teamInvites);
    expect(row.preset).toBe("admin_polar");
    expect(row.sections).toEqual({ allow: ["inbox", "bookings"] });
    const a = await accept(tokenOf(r.url), { name: "Кристине О", password: "correct-horse-battery" });
    expect(a.status).toBe(200);
    const [u] = await dbm.db().select().from(dbm.schema.users).where(eq(dbm.schema.users.name, "Кристине О"));
    expect(u.sections).toEqual({ allow: ["inbox", "bookings"] });
    const sess = await auth.sessionFromUser(u);
    const menu = (await import("@/lib/nav-role")).visibleNav(sess);
    expect(menu).toEqual(expect.arrayContaining(["today", "inbox", "bookings"]));
    for (const gone of ["orders", "clients", "money", "marketing", "settings", "tasks"]) expect(menu).not.toContain(gone);
    const [sh] = await dbm.db().select().from(dbm.schema.userShift).where(eq(dbm.schema.userShift.userId, u.id));
    expect(sh).toMatchObject({ mode: "own", week: { mon: ["14:00", "22:00"], tue: null }, vacations: [{ from: "2026-12-22", to: "2027-01-05" }] });
  });
  it("the owner role can still not be invited", async () => {
    expect((await post({ job: "owner", businesses: ["polar"] })).status).toBe(422);
  });
});

describe("isOnShift / onShiftUsers on the database", () => {
  it("business hours, own shifts, vacation, disabled", async () => {
    const anna = await mkUser("anna@t.l"); // HomeStory manager, business hours
    const kris = await mkUser("kris@t.l", { job: "admin", businesses: ["polar"] });
    const lien = await mkUser("lien@t.l", { job: "master", role: "staff" });
    const off = await mkUser("off@t.l", { active: false });
    await shift.saveShift(lien.id, { vacations: [{ from: "2026-12-10", to: "2026-12-20" }] });
    const mon11 = new Date("2026-12-14T09:00:00Z"); // Monday 11:00 Riga
    expect(await shift.isOnShift(anna.id, mon11)).toBe(true);
    expect(await shift.isOnShift(anna.id, new Date("2026-12-14T17:00:00Z"))).toBe(false); // 19:00
    expect(await shift.isOnShift(kris.id, new Date("2026-12-14T17:00:00Z"))).toBe(true); // Polar until 22
    expect(await shift.isOnShift(lien.id, mon11)).toBe(false); // vacation
    expect(await shift.isOnShift(lien.id, new Date("2026-12-21T09:00:00Z"))).toBe(true);
    expect(await shift.isOnShift(off.id, mon11)).toBe(false);
    expect(await shift.isOnShift("00000000-0000-0000-0000-000000000009", mon11)).toBe(false);
    expect((await shift.onShiftUsers("homestory", mon11)).sort()).toEqual([anna.id, owner.id].sort());
    expect((await shift.onShiftUsers("polar", mon11)).sort()).toEqual([kris.id, owner.id].sort());
    await shift.saveShift(anna.id, { mode: "own", week: { mon: ["14:00", "22:00"] } });
    expect(await shift.isOnShift(anna.id, mon11)).toBe(false);
    expect(await shift.isOnShift(anna.id, new Date("2026-12-14T13:00:00Z"))).toBe(true);
  });
  it("mig-all: «как у бизнеса» reads the inbox «Распределение» hours (one source); inbox callers pass the business", async () => {
    const anna = await mkUser("anna@t.l");
    const sat12 = new Date("2026-12-19T10:00:00Z"); // Saturday 12:00 Riga
    expect(await shift.isOnShift(anna.id, sat12)).toBe(true); // HomeStory Sat 10–14 (seeded)
    expect(await shift.shiftEndsAt(anna.id, sat12, "homestory")).toBe("14:00");
    const { saveRoutingSettings, clearRoutingCache, routingSettings } = await import("@/lib/crm/routing");
    const cur = await routingSettings("homestory");
    try {
      await saveRoutingSettings("homestory", { hours: { ...cur.hours, "6": null } }, owner.id);
      clearRoutingCache();
      expect(await shift.isOnShift(anna.id, sat12)).toBe(false);
      expect(await shift.shiftEndsAt(anna.id, sat12, "homestory")).toBeNull();
      expect((await shift.businessWeek("homestory")).sat).toBeNull();
    } finally { await saveRoutingSettings("homestory", { hours: cur.hours }, owner.id); clearRoutingCache(); }
    // the owner works both: for a Polar lead at 20:00 Polar's hours count, not HomeStory's
    const mon20 = new Date("2026-12-14T18:00:00Z");
    expect(await shift.isOnShift(owner.id, mon20, "polar")).toBe(true);
    expect(await shift.isOnShift(owner.id, mon20, "homestory")).toBe(false);
  });
  it("«Сейчас» for the team table comes from the same state", async () => {
    const anna = await mkUser("anna@t.l");
    expect(await shift.shiftState(anna.id, new Date("2026-12-14T09:00:00Z"))).toEqual({ state: "on", until: "18:00" });
    expect(await shift.shiftState(anna.id, new Date("2026-12-14T19:00:00Z"))).toEqual({ state: "off" });
  });
});

describe("saving sections and hours of a person", () => {
  it("PATCH stores sections and hours; the owner's sections are ignored", async () => {
    const anna = await mkUser("anna@t.l");
    const { PATCH } = await import("@/app/api/team/[id]/route");
    const patch = (id: string, b: unknown) => PATCH(new Request("https://polar.example.com/x", { method: "PATCH", headers: H, body: JSON.stringify(b) }), { params: Promise.resolve({ id }) });
    expect((await patch(anna.id, { sections: { allow: ["inbox", "tasks"] }, shift: { mode: "own", week: { sat: ["10:00", "14:00"] }, vacations: [{ from: "2026-12-22", to: "2027-01-05" }] } })).status).toBe(200);
    const [u] = await dbm.db().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, anna.id));
    expect(u.sections).toEqual({ allow: ["inbox", "tasks"] });
    expect((await shift.shiftState(anna.id, new Date("2026-12-23T09:00:00Z"))).state).toBe("vacation");
    expect((await patch(anna.id, { sections: null })).status).toBe(200);
    expect((await dbm.db().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, anna.id)))[0].sections).toBeNull();
    await patch(owner.id, { sections: { allow: [] } });
    expect((await dbm.db().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, owner.id)))[0].sections).toBeNull();
  });
});
