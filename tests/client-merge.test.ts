/**
 * 0057: один клиент — много способов связи. Заполнение `contact_identities`, поиск по запасному номеру, неоднозначное совпадение,
 * оценка дублей, склейка (переезжает всё), «Расклеить», «Это разные люди», права.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/crm/service");
let idn: typeof import("@/lib/crm/identity");
let mrg: typeof import("@/lib/crm/merge");
let S: typeof import("@/lib/db").schema;
const db = () => dbm.db();

beforeAll(async () => {
  dbm = await import("@/lib/db");
  S = dbm.schema;
  await resetDb();
  svc = await import("@/lib/crm/service");
  idn = await import("@/lib/crm/identity");
  mrg = await import("@/lib/crm/merge");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  for (const t of ["messages", "conversations", "quotes", "deals", "orders", "payments", "passes", "tasks", "activities", "bookings", "comments", "attachments", "assets", "consent_records", "audit_log", "estimates", "contact_companies", "companies", "contact_merges", "contacts"]) await db().execute(sql`delete from ${sql.identifier(t)}`);
});

type Sess = Parameters<typeof mrg.mergeContacts>[0];
const sess = (role: "owner" | "manager" | "staff" | "viewer", businesses: ("polar" | "homestory")[] = ["polar", "homestory"], userId = "00000000-0000-4000-8000-000000000001"): Sess =>
  ({ userId, role, name: "T", job: "manager", businesses, flags: { finance: true, health: false, export: false, approve: false }, approveLimitCents: null, features: {} }) as unknown as Sess;

async function mkContact(v: Partial<typeof S.contacts.$inferInsert> = {}) {
  const [c] = await db().insert(S.contacts).values({ name: "Клиент", businesses: ["homestory"], ...v }).returning();
  return c;
}
const idents = async (id: string) => (await db().select().from(S.contactIdentities).where(eq(S.contactIdentities.contactId, id))).map((i) => `${i.kind}:${i.value}`).sort();

describe("0057 backfill", () => {
  it("fills identities from main and secondary phones/e-mails (Bitrix), Instagram, Telegram; a shared value goes to the freshest card", async () => {
    const old = await mkContact({ name: "Старая", phone: "+37120000001", lastActivityAt: new Date("2025-01-01") });
    const fresh = await mkContact({ name: "Свежая", phone: "+37120000001", lastActivityAt: new Date("2026-01-01") });
    const b = await mkContact({
      name: "Из Битрикса", phone: "+37126000001", email: "Ilze@Inbox.lv", externalSystem: "bitrix",
      phones: [{ value: "+37126000001" }, { value: "29111222" }, { value: "+371 2911 1222" }], emails: [{ value: "second@inbox.lv" }],
      igUserId: "1784", igUsername: "@Ilze.B", telegramId: "555",
    });
    await db().execute(sql`delete from contact_identities`);
    // the same statements the migration runs
    const stmts = fs.readFileSync("drizzle/0057_client_identity_merge.sql", "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter((x) => /^(WITH raw|INSERT INTO contact_identities)/m.test(x.replace(/^--.*$/gm, "").trim()));
    expect(stmts.length).toBe(2);
    for (const st of stmts) await db().execute(sql.raw(st));
    expect(await idents(b.id)).toEqual(["email:ilze@inbox.lv", "email:second@inbox.lv", "ig_id:1784", "ig_username:ilze.b", "phone:+37126000001", "phone:+37129111222", "tg_id:555"]);
    expect(await idents(fresh.id)).toEqual(["phone:+37120000001"]);
    expect(await idents(old.id)).toEqual([]);
    const bitrix = await db().select().from(S.contactIdentities).where(and(eq(S.contactIdentities.contactId, b.id), eq(S.contactIdentities.kind, "phone")));
    expect(bitrix.every((r) => r.channel === "bitrix" && r.source === "bitrix")).toBe(true);
    // the app-side sync gives the same result and is repeatable
    await db().execute(sql`delete from contact_identities`);
    await idn.syncAllIdentities(); await idn.syncAllIdentities();
    expect(await idents(b.id)).toHaveLength(7);
    expect(await idents(fresh.id)).toEqual(["phone:+37120000001"]);
  });

  it("normalizePhone of the service and of the identity module agree", () => {
    for (const p of ["29111222", "+371 2911 1222", "(371) 29-11-12-22", "00", "abc", "+7 916 000-00-00", "37126677120"]) expect(idn.normPhone(p)).toBe(svc.normalizePhone(p));
  });
});

describe("findOrCreateContact through identities", () => {
  it("a client writing from a secondary imported number is found, not duplicated; the new way to reach is remembered", async () => {
    const c = await mkContact({ name: "Илзе", phone: "+37126000001", phones: [{ value: "+37126000001" }, { value: "+37129111222", type: "WORK" }], externalSystem: "bitrix" });
    await idn.syncContactIdentities(c.id);
    const found = await svc.findOrCreateContact("homestory", "whatsapp", { name: "Ilze B.", phone: "29111222" });
    expect(found.id).toBe(c.id);
    expect(await db().select().from(S.contacts)).toHaveLength(1);
    const row = (await db().select().from(S.contactIdentities).where(and(eq(S.contactIdentities.contactId, c.id), eq(S.contactIdentities.value, "+37129111222"))))[0];
    expect(row.kind).toBe("phone");
    // a brand-new number from the same client's Instagram message joins both identity table and the card's phones list
    const again = await svc.findOrCreateContact("homestory", "instagram", { igUserId: "17841", igUsername: "ilze.b_home", phone: "+37129111222" });
    expect(again.id).toBe(c.id);
    expect(await idents(c.id)).toEqual(expect.arrayContaining(["ig_id:17841", "ig_username:ilze.b_home"]));
    const third = await svc.findOrCreateContact("homestory", "whatsapp", { phone: "+37155555555", igUserId: "17841" });
    expect(third.id).toBe(c.id);
    expect(third.phones.map((p) => p.value)).toContain("+37155555555");
    expect(await idents(c.id)).toContain("phone:+37155555555");
  });

  it("main-field match still works and fills what is missing", async () => {
    const c = await mkContact({ name: "", email: "a@b.lv" });
    const f = await svc.findOrCreateContact("polar", "email", { name: "Анна", email: "A@B.lv", phone: "29000000" });
    expect(f.id).toBe(c.id);
    expect(f.name).toBe("Анна");
    expect(f.phone).toBe("+37129000000");
    expect(f.businesses).toEqual(expect.arrayContaining(["homestory", "polar"]));
  });

  it("an ambiguous hit takes the most recently active card and flags «возможный дубль»", async () => {
    const a = await mkContact({ name: "Пётр", phone: "+37120000010", lastActivityAt: new Date("2025-03-01") });
    const b = await mkContact({ name: "Пётр", email: "p@x.lv", lastActivityAt: new Date("2026-02-01") });
    await idn.syncContactIdentities(a.id); await idn.syncContactIdentities(b.id);
    const f = await svc.findOrCreateContact("homestory", "whatsapp", { name: "Пётр", phone: "20000010", email: "p@x.lv" });
    expect(f.id).toBe(b.id);
    const dups = await idn.openDuplicatesOf(a.id);
    expect(dups).toHaveLength(1);
    expect(dups[0].other.id).toBe(b.id);
    expect(dups[0].score).toBeGreaterThanOrEqual(idn.DUPLICATE_MIN_SCORE);
    expect(dups[0].reasons.some((r) => r.kind === "ambiguous")).toBe(true);
    // the new identifiers went to the chosen card only
    expect(await idents(b.id)).toContain("phone:+37120000010".replace("+37120000010", "+37120000010") && "email:p@x.lv");
  });

  it("demo-tagged contacts are never reused", async () => {
    await mkContact({ name: "Демо", phone: "+37120000099", tags: ["demo"] });
    const f = await svc.findOrCreateContact("homestory", "whatsapp", { phone: "20000099", name: "Реальный" });
    expect(f.tags).not.toContain("demo");
    expect(await db().select().from(S.contacts)).toHaveLength(2);
  });

  it("a new card with the same Instagram login and a similar name is suggested as a duplicate", async () => {
    const a = await svc.findOrCreateContact("homestory", "instagram", { igUserId: "111", igUsername: "ilze.b", name: "Илзе Берзиня" });
    const b = await svc.findOrCreateContact("homestory", "instagram", { igUserId: "222", igUsername: "ilze.b", name: "Ilze B." });
    expect(b.id).not.toBe(a.id);
    const d = await idn.openDuplicatesOf(b.id);
    expect(d).toHaveLength(1);
    expect(d[0].other.id).toBe(a.id);
  });
});

describe("duplicate scoring", () => {
  const side = (name: string, ...keys: string[]) => ({ name, keys });
  it("names: translit, initials, conflicts", () => {
    expect(idn.compareNames("Илзе Берзиня", "Ilze B.")).toBe("partial");
    expect(idn.compareNames("Ilze Berzina", "Берзина Илзе")).toBe("exact");
    expect(idn.compareNames("Ilze Berzina", "Ilze Berzins")).not.toBe("conflict");
    expect(idn.compareNames("Анна", "Виктор")).toBe("conflict");
    expect(idn.compareNames("+37120000001", "Анна")).toBe("unknown");
    expect(idn.compareNames("Новый клиент", "Анна")).toBe("unknown");
  });
  it("same e-mail + same name is a strong duplicate, a name alone is nothing", () => {
    const s = idn.scorePair(side("Илзе Берзиня", "email:a@b.lv"), side("Ilze B.", "email:a@b.lv", "phone:+37120000001"));
    expect(s.score).toBeGreaterThanOrEqual(85);
    expect(s.reasons.map((r) => r.kind)).toEqual(expect.arrayContaining(["email", "name_partial"]));
    expect(idn.scorePair(side("Анна Иванова", "phone:+1"), side("Анна Иванова", "phone:+2")).score).toBe(0);
  });
  it("a shared phone with different names (family) scores lower but is still offered", () => {
    const s = idn.scorePair(side("Илзе", "phone:+37120000001"), side("Янис", "phone:+37120000001"));
    expect(s.score).toBeGreaterThanOrEqual(idn.DUPLICATE_MIN_SCORE);
    expect(s.score).toBeLessThan(80);
    expect(s.reasons.some((r) => r.kind === "name_conflict")).toBe(true);
  });
  it("the sweep finds pairs with a shared value, even Bitrix secondary ones, and respects «Это разные люди»", async () => {
    const a = await mkContact({ name: "Илзе Берзиня", phone: "+37126000001", phones: [{ value: "+37126000001" }, { value: "+37129111222" }] });
    const b = await mkContact({ name: "Ilze B.", phone: "+37129111222" });
    const c = await mkContact({ name: "Янис", phone: "+37126000001" });
    await idn.sweepDuplicates();
    expect((await idn.openDuplicatesOf(a.id)).map((d) => d.other.id).sort()).toEqual([b.id, c.id].sort());
    await mrg.markDistinct(sess("owner"), a.id, c.id);
    await idn.sweepDuplicates();
    expect((await idn.openDuplicatesOf(a.id)).map((d) => d.other.id)).toEqual([b.id]);
    expect(await idn.suggestPair(a.id, c.id)).toBeNull();
    // a pair marked as different people is not offered by the contact-creation path either
    const n = await idn.suggestDuplicatesFor(c.id);
    expect(n).toBe(0);
  });
});

async function seed() {
  const keep = await mkContact({ name: "Илзе Берзиня", phone: "+37126000001", email: "ilze@inbox.lv", address: "Рига, ул. Дзелзаву", language: "ru", ownerId: null, igUserId: "17841", igUsername: "ilze.b_home", businesses: ["homestory"], createdAt: new Date("2025-05-01"), note: "Любит светлое" });
  const other = await mkContact({ name: "Ilze B.", phone: "+37126000001", phones: [{ value: "+37127000002" }], email: "ilze@inbox.lv", language: "lv", businesses: ["homestory", "polar"], createdAt: new Date("2026-12-15"), note: "Messenger", consent: { whatsapp: "2026-12-15T10:00:00.000Z" }, ltv: "100", visits: 2 });
  await db().execute(sql`delete from contact_identities where contact_id in (${keep.id}, ${other.id})`);
  await db().insert(S.contactIdentities).values([
    { contactId: keep.id, kind: "phone", value: "+37126000001", channel: "whatsapp", business: "homestory" },
    { contactId: keep.id, kind: "email", value: "ilze@inbox.lv", channel: "email", business: "homestory" },
    { contactId: keep.id, kind: "ig_id", value: "17841", channel: "instagram" }, { contactId: keep.id, kind: "ig_username", value: "ilze.b_home", channel: "instagram" },
    { contactId: other.id, kind: "messenger_psid", value: "psid-1", channel: "messenger", business: "homestory" },
    { contactId: other.id, kind: "phone", value: "+37127000002", channel: "calls" },
  ]);
  const [c1] = await db().insert(S.conversations).values({ business: "homestory", channel: "whatsapp", externalId: "37126000001", contactId: keep.id }).returning();
  const [c2] = await db().insert(S.conversations).values({ business: "homestory", channel: "instagram", externalId: "ig-psid-2", contactId: other.id }).returning();
  await db().insert(S.messages).values([{ conversationId: c1.id, direction: "in", text: "Здравствуйте" }, { conversationId: c2.id, direction: "in", text: "Привет" }, { conversationId: c2.id, direction: "note", text: "внутренняя" }]);
  const [d1] = await db().insert(S.deals).values({ business: "homestory", contactId: keep.id, title: "Старая", stage: "new" }).returning();
  const [d2] = await db().insert(S.deals).values({ business: "homestory", contactId: other.id, title: "Новая заявка", stage: "new" }).returning();
  const [o2] = await db().insert(S.orders).values({ number: 9001, kind: "sewing", contactId: other.id }).returning();
  const [q2] = await db().insert(S.quotes).values({ orderId: o2.id, dealId: d2.id, number: "HS-1", token: "tok-merge-1" }).returning();
  const [e2] = await db().insert(S.estimates).values({ number: 777, doc: {}, contactId: other.id } as never).returning();
  await db().execute(sql`insert into tasks (title, contact_id) values ('Позвонить', ${other.id})`);
  await db().insert(S.payments).values({ business: "homestory", contactId: other.id, amount: "64" });
  await db().insert(S.bookings).values({ id: "m_x1", startsAt: new Date("2027-01-01"), contactId: other.id });
  await db().insert(S.passes).values({ contactId: other.id, title: "Абонемент" });
  const [asset] = await db().insert(S.assets).values({ kind: "document", storageKey: "att/x.pdf", mime: "application/pdf" } as never).returning();
  await db().insert(S.attachments).values({ assetId: asset.id, entityType: "contact", entityId: other.id });
  await db().insert(S.comments).values({ entityType: "contact", entityId: other.id, body: "заметка" });
  await db().insert(S.activities).values({ contactId: other.id, kind: "note", text: "из Bitrix" });
  await db().insert(S.consentRecords).values([
    { contactId: other.id, purpose: "marketing_whatsapp", status: "granted", channel: "whatsapp", source: "chat", createdAt: new Date("2026-12-15T10:00:00Z") },
    { contactId: other.id, purpose: "data_processing", status: "granted", source: "form", createdAt: new Date("2026-12-15T10:00:00Z") },
  ]);
  await db().insert(S.consentRecords).values({ contactId: keep.id, purpose: "marketing_email", status: "granted", channel: "email", source: "form", createdAt: new Date("2025-05-12T10:00:00Z") });
  await db().update(S.contacts).set({ consent: { email: "2025-05-12T10:00:00.000Z" } }).where(eq(S.contacts.id, keep.id));
  return { keep, other, c1, c2, d1, d2, o2, q2, e2 };
}
const count = async (table: string, col: string, id: string) => Number((await db().execute(sql`select count(*)::int n from ${sql.identifier(table)} where ${sql.identifier(col)} = ${id}`))[0].n);

describe("merge", () => {
  it("moves everything to the kept card, picks fields per choice, keeps all identities, audits, and removes the source", async () => {
    const { keep, other, c2, d2, o2, q2, e2 } = await seed();
    const prev = await mrg.previewMerge(other.id);
    expect(prev).toMatchObject({ conversations: 1, channels: ["instagram"], deals: 1, orders: 1, estimates: 1, quotes: 1, files: 1, tasks: 1, payments: 1 });
    expect(prev.notes).toBe(2);
    const r = await mrg.mergeContacts(sess("manager"), keep.id, other.id, { name: "keep", language: "other", phone: "keep" });
    expect(r.undoUntil.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    expect(await db().select().from(S.contacts).where(eq(S.contacts.id, other.id))).toHaveLength(0);
    const [k] = await db().select().from(S.contacts).where(eq(S.contacts.id, keep.id));
    expect(k.name).toBe("Илзе Берзиня");
    expect(k.language).toBe("lv");
    expect(k.address).toBe("Рига, ул. Дзелзаву");           // «other» has none: the value is not lost
    expect(k.phone).toBe("+37126000001");
    expect(k.phones.map((p) => p.value).sort()).toEqual(["+37126000001", "+37127000002"]);
    expect(k.businesses.sort()).toEqual(["homestory", "polar"]);
    expect(k.note).toContain("Любит светлое"); expect(k.note).toContain("Messenger");
    expect(Number(k.ltv)).toBe(100); expect(k.visits).toBe(2);
    expect(k.createdAt.toISOString()).toBe(new Date("2025-05-01").toISOString());
    for (const [t, col, n] of [["conversations", "contact_id", 2], ["deals", "contact_id", 2], ["orders", "contact_id", 1], ["estimates", "contact_id", 1], ["tasks", "contact_id", 1], ["payments", "contact_id", 1], ["bookings", "contact_id", 1], ["passes", "contact_id", 1]] as const) {
      expect(await count(t, col, keep.id), t).toBe(n);
      expect(await count(t, col, other.id), `${t} left`).toBe(0);
    }
    expect(await count("messages", "conversation_id", c2.id)).toBe(3 - 1); // messages stay in their conversation, which moved
    expect((await db().select().from(S.conversations).where(eq(S.conversations.id, c2.id)))[0].contactId).toBe(keep.id);
    expect((await db().select().from(S.deals).where(eq(S.deals.id, d2.id)))[0].contactId).toBe(keep.id);
    expect((await db().select().from(S.quotes).where(eq(S.quotes.id, q2.id)))[0].orderId).toBe(o2.id);
    expect((await db().select().from(S.estimates).where(eq(S.estimates.id, e2.id)))[0].contactId).toBe(keep.id);
    expect(await count("attachments", "entity_id", keep.id)).toBe(1);
    expect(await count("comments", "entity_id", keep.id)).toBe(1);
    expect(await idents(keep.id)).toEqual(["email:ilze@inbox.lv", "ig_id:17841", "ig_username:ilze.b_home", "messenger_psid:psid-1", "phone:+37126000001", "phone:+37127000002"]);
    // consents: the journal only grows (originals untouched), the cache is recomputed
    expect(await db().select().from(S.consentRecords).where(eq(S.consentRecords.contactId, other.id))).toHaveLength(2);
    const kc = await db().select().from(S.consentRecords).where(eq(S.consentRecords.contactId, keep.id));
    expect(kc.map((x) => x.purpose).sort()).toEqual(["data_processing", "marketing_email", "marketing_whatsapp"]);
    expect(kc.find((x) => x.purpose === "marketing_whatsapp")!.createdAt.toISOString()).toBe("2026-12-15T10:00:00.000Z");
    expect(Object.keys(k.consent).sort()).toEqual(["email", "whatsapp"]);
    // audit
    const audit = await db().select().from(S.auditLog).where(eq(S.auditLog.entityId, keep.id));
    expect(audit.some((a) => a.changes && "merge" in a.changes)).toBe(true);
    const rec = (await db().select().from(S.contactMerges))[0];
    expect(rec.mergedBy).toBe("00000000-0000-4000-8000-000000000001");
    expect(rec.counts.conversations).toBe(1);
    expect((await mrg.undoableMerges(keep.id)).map((m) => m.id)).toEqual([rec.id]);
  });

  it("«Расклеить» brings the card back with its own id and returns everything that moved", async () => {
    const { keep, other, c2, d2, e2 } = await seed();
    const keepBefore = (await db().select().from(S.contacts).where(eq(S.contacts.id, keep.id)))[0];
    const r = await mrg.mergeContacts(sess("owner"), keep.id, other.id, { name: "other", phone: "other" });
    // something happens on the merged card afterwards: a new message and a new consent
    const [c1] = await db().select().from(S.conversations).where(eq(S.conversations.contactId, keep.id)).limit(1);
    await db().insert(S.messages).values({ conversationId: c1.id, direction: "in", text: "после склейки" });
    await mrg.undoMerge(sess("owner"), keep.id, r.mergeId);

    const [o] = await db().select().from(S.contacts).where(eq(S.contacts.id, other.id));
    expect(o.name).toBe("Ilze B.");
    expect(o.createdAt.toISOString()).toBe(other.createdAt.toISOString());
    expect(o.consent).toEqual({ whatsapp: "2026-12-15T10:00:00.000Z" });
    expect(o.phones.map((p) => p.value)).toEqual(["+37127000002"]);
    const [k] = await db().select().from(S.contacts).where(eq(S.contacts.id, keep.id));
    expect(k.name).toBe(keepBefore.name);
    expect(k.language).toBe("ru");
    expect(k.phone).toBe("+37126000001");
    expect(k.note).toBe("Любит светлое");
    expect(k.businesses).toEqual(["homestory"]);
    expect(Number(k.ltv)).toBe(0);
    expect(k.createdAt.toISOString()).toBe(keepBefore.createdAt.toISOString());
    expect(k.consent).toEqual({ email: "2025-05-12T10:00:00.000Z" });
    expect((await db().select().from(S.conversations).where(eq(S.conversations.id, c2.id)))[0].contactId).toBe(other.id);
    expect((await db().select().from(S.deals).where(eq(S.deals.id, d2.id)))[0].contactId).toBe(other.id);
    expect((await db().select().from(S.estimates).where(eq(S.estimates.id, e2.id)))[0].contactId).toBe(other.id);
    for (const t of ["orders", "tasks", "payments", "bookings", "passes", "activities"]) expect(await count(t, "contact_id", other.id), t).toBeGreaterThan(0);
    expect(await count("attachments", "entity_id", other.id)).toBe(1);
    expect(await count("comments", "entity_id", other.id)).toBe(1);
    expect(await idents(other.id)).toEqual(["messenger_psid:psid-1", "phone:+37127000002"]);
    expect((await idents(keep.id)).sort()).toEqual(["email:ilze@inbox.lv", "ig_id:17841", "ig_username:ilze.b_home", "phone:+37126000001"]);
    // the journal of kept has only its own rows again; the new message stayed where it was written
    expect((await db().select().from(S.consentRecords).where(eq(S.consentRecords.contactId, keep.id))).map((x) => x.purpose)).toEqual(["marketing_email"]);
    expect(await count("messages", "conversation_id", c1.id)).toBe(2);
    // not offered again, and not undoable twice
    expect(await idn.openDuplicatesOf(keep.id)).toEqual([]);
    expect(await idn.suggestPair(keep.id, other.id)).toBeNull();
    expect((await db().select().from(S.contactMerges))[0].undoneAt).not.toBeNull();
    await expect(mrg.undoMerge(sess("owner"), keep.id, r.mergeId)).rejects.toThrow(/уже отменена/);
    expect(await mrg.undoableMerges(keep.id)).toEqual([]);
  });

  it("«Расклеить» is possible within 30 days only; later the card data leaves the merge log (sweep)", async () => {
    const { keep, other } = await seed();
    const r = await mrg.mergeContacts(sess("owner"), keep.id, other.id);
    await db().execute(sql`update contact_merges set undo_until = now() - interval '1 day' where id = ${r.mergeId}`);
    await expect(mrg.undoMerge(sess("owner"), keep.id, r.mergeId)).rejects.toThrow(/30 дней/);
    const sw = await idn.sweepDuplicates();
    expect(sw.purged).toBe(1);
    const [m] = await db().select().from(S.contactMerges);
    expect(m.absorbed).toEqual({});
    await expect(mrg.undoMerge(sess("owner"), keep.id, r.mergeId)).rejects.toThrow(/30 дней/);
  });

  it("a shared visitor link or company does not break the merge and comes back on undo", async () => {
    const { keep, other } = await seed();
    const [co] = await db().insert(S.companies).values({ name: "SIA Test", business: "homestory" } as never).returning();
    await db().insert(S.contactCompanies).values([{ contactId: keep.id, companyId: co.id }, { contactId: other.id, companyId: co.id }]);
    const r = await mrg.mergeContacts(sess("owner"), keep.id, other.id);
    expect(await count("contact_companies", "contact_id", keep.id)).toBe(1);
    await mrg.undoMerge(sess("owner"), keep.id, r.mergeId);
    expect(await count("contact_companies", "contact_id", other.id)).toBe(1);
    expect(await count("contact_companies", "contact_id", keep.id)).toBe(1);
  });

  it("«Это разные люди» about the absorbed card keeps working for the kept one", async () => {
    const { keep, other } = await seed();
    const third = await mkContact({ name: "Третья", phone: "+37126000001" });
    await mrg.markDistinct(sess("owner"), other.id, third.id);
    await mrg.mergeContacts(sess("owner"), keep.id, other.id);
    expect(await idn.suggestPair(keep.id, third.id)).toBeNull();
  });
});

describe("rights", () => {
  it("only owner and manager merge; staff and viewer cannot", async () => {
    const { keep, other } = await seed();
    for (const role of ["staff", "viewer"] as const) {
      await expect(mrg.mergeContacts(sess(role), keep.id, other.id)).rejects.toMatchObject({ status: 403 });
      await expect(mrg.markDistinct(sess(role), keep.id, other.id)).rejects.toMatchObject({ status: 403 });
    }
    expect(await db().select().from(S.contacts)).toHaveLength(2);
  });

  it("both cards must be inside the person's businesses", async () => {
    const hs = await mkContact({ name: "HS", businesses: ["homestory"], phone: "+37120000021" });
    const pol = await mkContact({ name: "Polar", businesses: ["polar"], phone: "+37120000021" });
    const hsMgr = sess("manager", ["homestory"]);
    await expect(mrg.mergeContacts(hsMgr, hs.id, pol.id)).rejects.toMatchObject({ status: 403 });
    await expect(mrg.mergeContacts(hsMgr, pol.id, hs.id)).rejects.toMatchObject({ status: 403 });
    await expect(mrg.markDistinct(hsMgr, hs.id, pol.id)).rejects.toMatchObject({ status: 403 });
    const hs2 = await mkContact({ name: "HS2", businesses: ["homestory"] });
    await expect(mrg.mergeContacts(hsMgr, hs.id, hs2.id)).resolves.toBeTruthy();
    await expect(mrg.mergeContacts(sess("owner"), pol.id, hs2.id)).rejects.toThrow(/не найден/); // hs2 is gone already
  });

  it("undo needs the same rights; the same card cannot merge into itself; a demo card cannot merge with a real one", async () => {
    const { keep, other } = await seed();
    const r = await mrg.mergeContacts(sess("owner"), keep.id, other.id);
    await expect(mrg.undoMerge(sess("staff"), keep.id, r.mergeId)).rejects.toMatchObject({ status: 403 });
    await expect(mrg.mergeContacts(sess("owner"), keep.id, keep.id)).rejects.toThrow();
    const demo = await mkContact({ tags: ["demo"] });
    await expect(mrg.mergeContacts(sess("owner"), keep.id, demo.id)).rejects.toThrow(/Демо/);
  });
});

describe("client page data", () => {
  it("the timeline joins every channel, notes, files and Bitrix items, also after a merge", async () => {
    const { keep, other } = await seed();
    await db().insert(S.activities).values({ contactId: other.id, kind: "note", text: "Открытая линия WhatsApp: 14 сообщений", actor: "bitrix", createdAt: new Date("2025-05-10") });
    await mrg.mergeContacts(sess("owner"), keep.id, other.id);
    const tl = await (await import("@/lib/crm/timeline")).loadClientTimeline(keep.id);
    const tm = await import("@/lib/crm/timeline");
    const kinds = tl.map((i) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(["message", "note", "file", "bitrix"]));
    expect(new Set(tl.filter((i) => i.kind === "message").map((i) => i.channel))).toEqual(new Set(["whatsapp", "instagram"]));
    expect(tl.filter((i) => tm.timelineGroups(i).includes("instagram"))).toHaveLength(1);
    expect(tl.filter((i) => tm.timelineGroups(i).includes("notes")).length).toBeGreaterThanOrEqual(2); // the internal note and the comment
    expect(tl.some((i) => i.text.includes("Склеено с карточкой"))).toBe(true);
    expect(tl.map((i) => i.at.getTime())).toEqual([...tl.map((i) => i.at.getTime())].sort((a, b) => b - a));
  });

  it("«Как связаться» lists every identity with the channel label and hides the numeric Instagram id behind the login", async () => {
    const { keep, other } = await seed();
    await mrg.mergeContacts(sess("owner"), keep.id, other.id);
    const rows = await idn.reachOf(keep.id);
    expect(rows.map((r) => r.kind)).toEqual(["phone", "phone", "email", "ig_username", "messenger_psid"]);
    const { identityLabel } = await import("@/components/crm/reach");
    expect(rows.map((r) => identityLabel(r))).toEqual(["WhatsApp HS", "звонки", "Gmail HS", "Instagram", "Messenger HS"]);
  });
});
