/** M1-8: «Откуда узнали?»: one chip per booking (Polar) / order (HomeStory measure) / deal; rights; audit; and it fills the unknown source in the table. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, mkDeal } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db"); let hf: typeof import("@/lib/marketing/how-found"); let money: typeof import("@/lib/marketing/money");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); hf = await import("@/lib/marketing/how-found"); money = await import("@/lib/marketing/money"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); });

async function booking(contactId: string) {
  const [b] = await dbm.db().insert(dbm.schema.bookings).values({ id: `m_${crypto.randomUUID()}`, startsAt: new Date("2026-11-10T10:00:00Z"), contactId, origin: "manual" } as never).returning();
  return b;
}
async function order(contactId: string) {
  const [o] = await dbm.db().insert(dbm.schema.orders).values({ number: Math.floor(Math.random() * 1e6), kind: "sewing", contactId, measureAt: new Date("2026-11-10T10:00:00Z") } as never).returning();
  return o;
}
const contact = async (b: "polar" | "homestory") => (await mkDeal(b, { source: "web", at: "2026-11-09" })).contactId;

describe("setting and clearing", () => {
  it("Polar booking: the chips of Polar, the answer is saved, tapping again clears it", async () => {
    const b = await booking(await contact("polar"));
    const before = await hf.getHowFound(u.mgrPolar, "booking", b.id);
    expect(before.source).toBeNull(); expect(before.chips.map((c) => c.key)).toContain("club_member"); expect(before.chips.map((c) => c.key)).not.toContain("designer");
    await hf.setHowFound(u.mgrPolar, "booking", b.id, "friends");
    expect((await hf.getHowFound(u.mgrPolar, "booking", b.id)).source).toBe("friends");
    await hf.setHowFound(u.mgrPolar, "booking", b.id, "google"); // changes, still one row
    expect(await dbm.db().select().from(dbm.schema.leadHowFound)).toHaveLength(1);
    await hf.setHowFound(u.mgrPolar, "booking", b.id, null);
    expect(await dbm.db().select().from(dbm.schema.leadHowFound)).toHaveLength(0);
  });
  it("HomeStory measure (order): HomeStory chips", async () => {
    const o = await order(await contact("homestory"));
    const r = await hf.getHowFound(u.mgrHs, "order", o.id);
    expect(r.chips.map((c) => c.key)).toContain("designer");
    await hf.setHowFound(u.mgrHs, "order", o.id, "designer");
    expect((await hf.getHowFound(u.owner, "order", o.id)).source).toBe("designer");
  });
  it("a chip that is not in the list is refused; so is a record of another business; the audit has the change", async () => {
    const b = await booking(await contact("polar"));
    await expect(hf.setHowFound(u.mgrPolar, "booking", b.id, "designer")).rejects.toMatchObject({ httpStatus: 422 });
    await expect(hf.setHowFound(u.mgrHs, "booking", b.id, "friends")).rejects.toMatchObject({ status: 403 });
    await hf.setHowFound(u.mgrPolar, "booking", b.id, "friends");
    const log = await dbm.db().select().from(dbm.schema.auditLog).where(and(eq(dbm.schema.auditLog.entityType, "booking"), eq(dbm.schema.auditLog.entityId, b.id)));
    expect(log.some((l) => JSON.stringify(l.changes).includes("friends"))).toBe(true);
  });
  it("a record that does not exist is 404", async () => {
    await expect(hf.getHowFound(u.owner, "deal", crypto.randomUUID())).rejects.toMatchObject({ httpStatus: 404 });
  });
  it("the same answer twice writes no second audit row", async () => {
    const b = await booking(await contact("polar"));
    await hf.setHowFound(u.owner, "booking", b.id, "friends"); await hf.setHowFound(u.owner, "booking", b.id, "friends");
    expect((await dbm.db().select().from(dbm.schema.auditLog).where(and(eq(dbm.schema.auditLog.entityType, "booking"), eq(dbm.schema.auditLog.entityId, b.id)))).filter((l) => JSON.stringify(l.changes).includes("how_found"))).toHaveLength(1);
  });
});

describe("it feeds the sources table", () => {
  it("a lead without a UTM stays «Не определён» until the client answers; then it moves to the named source (declared)", async () => {
    const { contactId } = await mkDeal("polar", { source: "web", at: "2026-11-09" });
    const unknown = async () => (await money.sourcesTable("polar", "2026-11-01", "2026-11-17", { meta: 0, google: 0 })).find((r) => r.key === "unknown")!;
    expect((await unknown()).leads).toBe(1);
    const b = await booking(contactId);
    await hf.setHowFound(u.owner, "booking", b.id, "friends");
    expect((await unknown()).leads).toBe(0);
    const rows = await money.sourcesTable("polar", "2026-11-01", "2026-11-17", { meta: 0, google: 0 });
    expect(rows.find((r) => r.key === "referral")).toMatchObject({ leads: 1, viaDeclared: 1, viaTracked: 0 });
  });
});
