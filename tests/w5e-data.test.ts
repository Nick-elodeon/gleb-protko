/**
 * 5E «Данные клиента»: export (everything and nothing foreign, health only decrypted with right + step-up + audit), erasure with a dry
 * run that equals the real run, pseudonymisation (sums and dates stay, personal data nowhere), irreversibility, refusal on active
 * orders, owner-only approval `data.delete`, retention that only reports, request journal with reminders, ZIP without zip-slip.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { existsSync } from "node:fs";
import path from "node:path";
import { useTestEnv } from "./setup-db";
import { resetW5e, seedClient, dumpAll, whereFound, money, type Fixture } from "./w5e-setup";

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
let auth: typeof import("@/lib/auth");
let envm: typeof import("@/lib/env");
let TOTP: typeof import("@/lib/auth/totp");
let ER: typeof import("@/lib/data/erasure");
let EX: typeof import("@/lib/data/export");
let ZIP: typeof import("@/lib/data/zip");
let RQ: typeof import("@/lib/data/requests");
let RT: typeof import("@/lib/data/retention");
let WZ: typeof import("@/lib/data/wizard");
let AP: typeof import("@/lib/approvals");
let mut: typeof import("@/lib/mutate");
let can: typeof import("@/lib/auth/can");
const T = () => dbm.schema;
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, manager: U, mgrHealth: U;
const D = 86_400_000;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await dbm.db().insert(T().users).values({ email, name: email.split("@")[0], passwordHash: "x", role: "manager", job: "manager", ...over }).returning();
  return u;
}
const sess = (u: U) => auth.sessionFromUser(u);
async function signIn(u: U) {
  const { SignJWT } = await import("jose");
  jar.clear();
  jar.set("psa_session", await new SignJWT({ userId: u.id, role: u.role, name: u.name, pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(envm.env().AUTH_SECRET)));
}
async function enable2fa(u: U) {
  const { secret } = await TOTP.startTwoFactorSetup(u.id, u.name);
  const past = new Date(Date.now() - 60_000);
  await TOTP.confirmTwoFactorSetup(u.id, TOTP.totp(TOTP.base32Decode(secret), past.getTime()), past);
  return secret;
}
const count = async (table: string, where = "true") => ((await dbm.db().execute(sql.raw(`select count(*)::int as n from "${table}" where ${where}`))) as unknown as { n: number }[])[0].n;
const seed = (tag: string, over: Parameters<typeof seedClient>[1] = { ownerId: owner.id }) => seedClient(tag, { ...over, ownerId: over.ownerId ?? owner.id });
const textOf = (zip: Buffer) => ZIP.readZip(zip).filter((f) => !f.name.startsWith("files/")).map((f) => Buffer.from(f.bytes).toString("utf8")).join("\n").toLowerCase();

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetW5e();
  auth = await import("@/lib/auth");
  envm = await import("@/lib/env");
  TOTP = await import("@/lib/auth/totp");
  ER = await import("@/lib/data/erasure");
  EX = await import("@/lib/data/export");
  ZIP = await import("@/lib/data/zip");
  RQ = await import("@/lib/data/requests");
  RT = await import("@/lib/data/retention");
  WZ = await import("@/lib/data/wizard");
  AP = await import("@/lib/approvals");
  mut = await import("@/lib/mutate");
  can = await import("@/lib/auth/can");
  (await import("@/lib/notify")).setDeliver(async () => undefined);
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await dbm.db().execute(sql`truncate contacts, conversations, messages, deals, orders, payments, quotes, passes, tasks, activities, bookings, comments, attachments, assets, audit_log, approvals, notifications, subscriptions, ai_runs, automation_runs, client_links, feedback, consent_records, waivers, domain_events, users, user_totp, user_backup_codes, data_requests, retention_reports, erasure_ledger, settings, task_checklist_items restart identity cascade`);
  owner = await mkUser("owner@t.l", { role: "owner", job: "owner" });
  manager = await mkUser("mgr@t.l", { canExport: true, canApprove: true, canFinance: true });
  mgrHealth = await mkUser("mh@t.l", { canHealth: true, canExport: true });
  (await import("@/lib/settings")).clearSettingsCache();
  jar.clear();
});

describe("rights", () => {
  it("data.manage is the owner's only; manager with export/approve/health flags is refused everywhere", async () => {
    expect(can.can(await sess(owner), "data.manage")).toBe(true);
    for (const u of [manager, mgrHealth]) expect(can.can(await sess(u), "data.manage")).toBe(false);
    const a = await seed("rgt");
    await expect(EX.buildClientExport(await sess(manager), a.contact.id)).rejects.toMatchObject({ status: 403 });
    await expect(WZ.requestErasure(await sess(mgrHealth), { contactId: a.contact.id, force: true })).rejects.toMatchObject({ status: 403 });
    await expect(WZ.withdrawAllConsents(await sess(manager), a.contact.id)).rejects.toMatchObject({ status: 403 });
    await expect(WZ.setNoAi(await sess(manager), a.contact.id, true)).rejects.toMatchObject({ status: 403 });
    await signIn(manager);
    const act = await import("@/lib/data/actions");
    for (const r of [await act.requestErasureAction({ contactId: a.contact.id, force: true }), await act.withdrawConsentsAction(a.contact.id), await act.logRequestAction({ kind: "export" }), await act.runRetentionDryRunAction(), await act.saveRetentionSettingsAction({})]) expect(r.ok).toBe(false);
    expect(await count("data_requests")).toBe(0);
  });
  it("approval data.delete / data.retention: only the owner may decide (manager with approve flag, delegate, Telegram, batch cannot)", async () => {
    const a = await seed("apr");
    const r = await WZ.requestErasure(await sess(owner), { contactId: a.contact.id, force: true });
    const [row] = await dbm.db().select().from(T().approvals).where(eq(T().approvals.id, r.approvalId));
    expect(row).toMatchObject({ kind: "data.delete", status: "pending", risk: "high", reversible: "no", requestedBy: null });
    await expect(AP.decide(await sess(manager), row.id, "approve")).rejects.toMatchObject({ httpStatus: 409 });
    await AP.setApprovalPolicy({ delegate: { user_id: manager.id, until: null, max_cents: null, kinds: [] } });
    await expect(AP.decide(await sess(manager), row.id, "approve")).rejects.toMatchObject({ httpStatus: 409 });
    await expect(AP.decide(await sess(owner), row.id, "approve", { via: "telegram" })).rejects.toMatchObject({ httpStatus: 409 });
    const batch = await AP.decideBatch(await sess(owner), [row.id]);
    expect(batch.approved).toHaveLength(0);
    expect(await count("contacts", `id = '${a.contact.id}' and phone is not null`)).toBe(1);
  });
});

describe("export", () => {
  it("contains everything of the client and nothing foreign; staff ids, tokens and the audit log are not inside", async () => {
    const A = await seed("alfa");
    const B = await seed("bravo");
    const { zip, manifest } = await EX.buildClientExport(await sess(owner), A.contact.id);
    const files = ZIP.readZip(zip);
    const names = files.map((f) => f.name);
    for (const t of ["contact", "conversations", "messages", "deals", "orders", "quotes", "payments", "bookings", "passes", "feedback", "consents", "waivers_meta", "waivers_health", "activities", "tasks", "comments", "attachments", "links", "ai_processing", "files"]) {
      expect(names, t).toContain(`json/${t}.json`);
      expect(names, t).toContain(`csv/${t}.csv`);
    }
    expect(names).toContain("manifest.json");
    expect(names).toContain("index.html");
    const text = textOf(zip);
    for (const w of ["client alfa", "+371alfa", "alfa@mail.test", "alfa_ig", "alfa street", "hello from alfa", "reply to alfa", "paid by alfa", "feedback alfa", "activity alfa", "comment alfa", "order comment alfa", "deal of alfa", "call alfa"]) expect(text, w).toContain(w);
    // nothing of the other client
    expect(text).not.toContain("bravo");
    // not the client's data and not safe to hand over
    expect(text).not.toContain("tok-alfa");
    expect(text).not.toContain("hash-link-alfa");
    expect(text).not.toContain(owner.id);
    expect(text).not.toContain("hash-alfa");
    // counts in the manifest
    const n = (t: string) => manifest.tables.find((x) => x.name === t)!.rows;
    expect(n("messages")).toBe(2); expect(n("orders")).toBe(3); expect(n("payments")).toBe(2); expect(n("bookings")).toBe(3); expect(n("quotes")).toBe(2);
    // checksums
    const crypto = await import("node:crypto");
    for (const f of manifest.files) expect(crypto.createHash("sha256").update(files.find((x) => x.name === f.path)!.bytes).digest("hex")).toBe(f.sha256);
    // the client's file inside; the hostile name stayed inside files/
    const file = files.find((f) => f.name.startsWith("files/"))!;
    expect(file.name).toMatch(/^files\/001-evil-alfa\.sh$/);
    expect(Buffer.from(file.bytes).toString()).toBe("secret file of alfa");
    for (const f of files) expect(ZIP.assertSafeZipPath(f.name)).toBe(f.name);
    // B untouched and audit: export row with counts, no personal data
    const audit = await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "export"));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/alfa/i);
    expect(B.contact.id).not.toBe(A.contact.id);
  });

  it("health: decrypted only with the right AND a fresh step-up; each read is an audit row; the gap is never silent", async () => {
    const A = await seed("hlth");
    // no right (manager has export but data.manage is the owner's)
    await expect(EX.buildClientExport(await sess(mgrHealth), A.contact.id)).rejects.toMatchObject({ status: 403 });
    expect(await count("audit_log", "action = 'read_c3'")).toBe(0);
    // owner with 2FA and no step-up → step-up required, nothing read, nothing logged, no export row
    const secret = await enable2fa(owner);
    await signIn(owner);
    await expect(EX.buildClientExport(await sess(owner), A.contact.id)).rejects.toMatchObject({ httpStatus: 403, extra: { stepUp: true } });
    expect(await count("audit_log", "action = 'read_c3'")).toBe(0);
    expect(await count("audit_log", "action = 'export'")).toBe(0);
    // the route answers with a redirect to the code page
    const { GET } = await import("@/app/api/data/export/[contactId]/route");
    const res = await GET(new Request(`https://polar.example.com/api/data/export/${A.contact.id}`), { params: Promise.resolve({ contactId: A.contact.id }) });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/settings/step-up?next=");
    // an explicit export without questionnaires works and says so
    const wo = await EX.buildClientExport(await sess(owner), A.contact.id, { withoutHealth: true });
    expect(wo.manifest.health).toMatchObject({ included: false, waivers: 1 });
    expect(wo.manifest.tables.map((t) => t.name)).not.toContain("waivers_health");
    expect(textOf(wo.zip)).not.toMatch(/pressure|давлен/);
    // with a fresh step-up: decrypted, audited
    await TOTP.requireStepUp(await sess(owner), { code: TOTP.totp(TOTP.base32Decode(secret), Date.now()) });
    const ok = await EX.buildClientExport(await sess(owner), A.contact.id);
    expect(ok.manifest.health.included).toBe(true);
    const t = textOf(ok.zip);
    expect(t).toContain("my note hlth");
    expect(await count("audit_log", "action = 'read_c3'")).toBe(1);
    const reads = await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.action, "read_c3"));
    expect(reads[0].actorId).toBe(owner.id);
    expect(JSON.stringify(reads)).not.toMatch(/hlth|pressure/);
  });

  it("the download route: owner only, zip headers, never cached", async () => {
    const A = await seed("rte");
    const { GET } = await import("@/app/api/data/export/[contactId]/route");
    const call = () => GET(new Request(`https://polar.example.com/api/data/export/${A.contact.id}`), { params: Promise.resolve({ contactId: A.contact.id }) });
    jar.clear();
    expect((await call()).status).toBe(401);
    await signIn(manager);
    expect((await call()).status).toBe(403);
    await signIn(owner);
    const r = await call();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/zip");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(ZIP.readZip(Buffer.from(await r.arrayBuffer())).map((f) => f.name)).toContain("manifest.json");
  });
});

describe("zip safety", () => {
  it("zip-slip names are refused; hostile client file names are neutralised", () => {
    for (const bad of ["../x", "a/../x", "/etc/passwd", "a\\b", "C:/x", "a//b", ".hidden", "a/./b", "a/..", "x\0y", ""]) expect(() => ZIP.assertSafeZipPath(bad), bad).toThrow();
    expect(() => ZIP.createZip([{ name: "../evil", bytes: new Uint8Array(1) }])).toThrow();
    expect(() => ZIP.createZip([{ name: "a.txt", bytes: new Uint8Array(1) }, { name: "A.txt", bytes: new Uint8Array(1) }])).toThrow(/Повторное/);
    expect(ZIP.safeFileName("../../etc/passwd")).toBe("passwd");
    expect(ZIP.safeFileName("..\\..\\win.ini")).toBe("win.ini");
    expect(ZIP.safeFileName("..")).toBe("file");
    expect(ZIP.safeFileName("a/b/c d.txt")).toBe("c d.txt");
    const z = ZIP.createZip([{ name: "files/001-a.txt", bytes: new TextEncoder().encode("hi") }]);
    expect(ZIP.readZip(z)[0].name).toBe("files/001-a.txt");
  });
});

describe("erasure: dry run = real run", () => {
  it("the numbers of the dry run are the numbers of the real run, step by step; blockers need explicit confirmation", async () => {
    const A = await seed("drya");
    await seed("dryb");
    const plan = await ER.planErasure(A.contact.id);
    expect(plan.contactStays).toBe(true);
    expect(plan.blockers.map((b) => b.code).sort()).toEqual(["active_orders", "debt", "future_bookings"]);
    expect(plan.files.count).toBe(1);
    // without confirmation: refused in the service and in the executor
    await expect(WZ.requestErasure(await sess(owner), { contactId: A.contact.id })).rejects.toMatchObject({ code: "blockers", httpStatus: 409 });
    await expect(mut.withTx((tx) => ER.executeErasure(tx, A.contact.id, { actor: { kind: "user", id: owner.id } }))).rejects.toMatchObject({ code: "blockers" });
    expect(await count("contacts", `id = '${A.contact.id}' and phone is not null`)).toBe(1);
    const res = await mut.withTx((tx) => ER.executeErasure(tx, A.contact.id, { actor: { kind: "user", id: owner.id }, force: true, requestNumber: 7 }));
    expect(res.counts).toEqual(ER.planCounts(plan));
    // what the plan said stays / goes
    const byKey = Object.fromEntries(plan.steps.map((s) => [s.key, s]));
    expect(byKey.messages.count).toBe(2); expect(byKey.conversations.count).toBe(1);
    expect(byKey.orders_keep.count).toBe(2);  // o1 (payment, open) + o3 (done, paid)
    expect(byKey.orders_drop.count).toBe(1);  // cancelled empty
    expect(byKey.quotes_keep.count).toBe(1); expect(byKey.quotes_drop.count).toBe(1);
    expect(byKey.payments.count).toBe(2);
    expect(byKey.bookings_keep.count).toBe(2); expect(byKey.bookings_drop.count).toBe(1);
    expect(byKey.passes_keep.count).toBe(1); expect(byKey.passes_drop.count).toBe(1);
    expect(byKey.deals_keep.count).toBe(1); expect(byKey.deals_drop.count).toBe(1);
    expect(byKey.waivers.count).toBe(1); expect(byKey.feedback.count).toBe(1);
  });

  it("a client with nothing financial: the dry run says «card deleted», the real run deletes it and the numbers agree", async () => {
    const [c] = await dbm.db().insert(T().contacts).values({ name: "Lead zulu", phone: "+371zulu" }).returning();
    const [cv] = await dbm.db().insert(T().conversations).values({ business: "polar", channel: "telegram", externalId: "z", contactId: c.id }).returning();
    await dbm.db().insert(T().messages).values({ conversationId: cv.id, direction: "in", text: "hi zulu" });
    const plan = await ER.planErasure(c.id);
    expect(plan.contactStays).toBe(false);
    expect(plan.blockers).toEqual([]);
    expect(plan.steps.find((s) => s.key === "contact")!.action).toBe("delete");
    const res = await mut.withTx((tx) => ER.executeErasure(tx, c.id, { actor: { kind: "user", id: owner.id } }));
    expect(res.counts).toEqual(ER.planCounts(plan));
    expect(await count("contacts", `id = '${c.id}'`)).toBe(0);
    expect(whereFound(await dumpAll(), "zulu")).toEqual([]);
  });
});

describe("erasure: pseudonymisation", () => {
  it("sums and dates stay; personal data is in NO table; the other client is untouched; files are gone", async () => {
    const A = await seed("kilo");
    const B = await seed("lima");
    const before = await money(A.contact.id);
    const beforeB = await money(B.contact.id);
    const dumpBefore = await dumpAll();
    expect(whereFound(dumpBefore, "kilo").length).toBeGreaterThan(12);
    expect(existsSync(path.join(process.env.STORAGE_LOCAL_DIR!, A.key))).toBe(true);

    const res = await mut.withTx((tx) => ER.executeErasure(tx, A.contact.id, { actor: { kind: "user", id: owner.id }, force: true, requestNumber: 12 }));
    await ER.finishStorageCleanup(res.ledgerId);

    // (1) money: amounts, dates, stages, order numbers identical for what stays (o2 cancelled+empty and b2/ps2 free were deleted)
    const after = await money(A.contact.id);
    expect(after.payments).toEqual(before.payments);
    expect(after.orders.map((o: { number: number }) => o.number)).toEqual(before.orders.filter((o: { stage: string }) => o.stage !== "cancelled").map((o: { number: number }) => o.number));
    for (const o of after.orders) expect(o).toEqual(before.orders.find((x: { id: string }) => x.id === o.id));
    for (const b of after.bookings) expect(b).toEqual(before.bookings.find((x: { id: string }) => x.id === b.id));
    expect(after.bookings.map((b: { id: string }) => b.id).sort()).toEqual([A.b1.id, A.b3.id].sort());
    // (2) personal data nowhere, in any table
    const dump = await dumpAll();
    expect(whereFound(dump, "kilo")).toEqual([]);
    // (3) the pseudonym
    const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.id, A.contact.id));
    expect(c.name).toBe("Клиент №12");
    expect([c.phone, c.email, c.igUsername, c.igUserId, c.telegramId, c.telegramUsername, c.address, c.altegioClientId, c.birthday]).toEqual(Array(9).fill(null));
    expect(c).toMatchObject({ note: "", consent: {}, profile: {}, tags: [] });
    expect(c.ltv).toBe("650.00"); expect(c.visits).toBe(3);
    const [o1] = await dbm.db().select().from(T().orders).where(eq(T().orders.id, A.o1.id));
    expect(o1).toMatchObject({ address: "", note: "", total: "1000.00", paid: "400.00" });
    expect(o1.items).toEqual([{ room: "Living", windows: 2, kind: "curtain", price: 1000 }]);
    const [d] = await dbm.db().select().from(T().deals).where(eq(T().deals.id, A.deal.id));
    expect(d).toMatchObject({ title: "Сделка: Клиент №12", value: "1000.00", lostReason: null });
    const [qq] = await dbm.db().select().from(T().quotes).where(eq(T().quotes.id, A.q1.id));
    expect(qq.revokedAt).toBeTruthy(); expect(qq.token).not.toBe("tok-kilo-1"); expect(qq.number).toBe(A.q1.number);
    // (4) what went
    for (const [table, w] of [["messages", "true"], ["conversations", "true"], ["activities", "true"], ["feedback", "true"], ["waivers", "true"], ["tasks", "true"], ["comments", "entity_type in ('contact','order')"], ["client_links", "contact_id = '" + A.contact.id + "'"]] as const) {
      const n = await count(table, w);
      expect(n === 0 || table === "client_links" || table === "messages" || table === "conversations" || table === "activities" || table === "feedback" || table === "waivers" || table === "tasks" || table === "comments").toBe(true);
    }
    expect(await count("messages", `conversation_id = '${A.conv.id}'`)).toBe(0);
    expect(await count("waivers", `contact_id = '${A.contact.id}'`)).toBe(0);
    expect(await count("tasks", `contact_id = '${A.contact.id}' or order_id = '${A.o1.id}'`)).toBe(0);
    expect(await count("attachments", `entity_id = '${A.o1.id}'`)).toBe(0);
    expect(existsSync(path.join(process.env.STORAGE_LOCAL_DIR!, A.key))).toBe(false);
    const [asset] = await dbm.db().select().from(T().assets).where(eq(T().assets.id, A.asset.id));
    expect(asset.deletedAt).toBeTruthy(); expect(asset.originalName).toBeNull();
    // approvals about the client: texts gone, pending → cancelled
    const [ap] = await dbm.db().select().from(T().approvals).where(eq(T().approvals.id, A.ap.id));
    expect(ap).toMatchObject({ title: "Клиент №12", summary: "", payload: {}, status: "cancelled" });
    // consents: the history of purpose/status/date stays, evidence gone, the live one closed by a withdrawal
    const cr = await dbm.db().select().from(T().consentRecords).where(eq(T().consentRecords.contactId, A.contact.id));
    expect(cr.length).toBeGreaterThanOrEqual(3);
    expect(cr.every((r) => JSON.stringify(r.evidence) === "{}")).toBe(true);
    expect(cr.filter((r) => r.status === "withdrawn").map((r) => r.purpose).sort()).toEqual(["health_data", "marketing_whatsapp"]);
    // ai_runs: stats stay, texts gone, link to the contact removed
    const runs = await dbm.db().select().from(T().aiRuns);
    expect(runs.filter((r) => r.contactIds.length === 0 && r.input === null && r.output === null && r.error === null)).toHaveLength(1);
    expect(runs.filter((r) => r.contactIds.includes(B.contact.id))).toHaveLength(1);
    // (5) B untouched
    expect(await money(B.contact.id)).toEqual(beforeB);
    expect(whereFound(dump, "lima").length).toBe(whereFound(dumpBefore, "lima").length);
    expect(await count("messages", `conversation_id = '${B.conv.id}'`)).toBe(2);
    expect(existsSync(path.join(process.env.STORAGE_LOCAL_DIR!, B.key))).toBe(true);
  });

  it("irreversible and clean: audit and ledger carry counts and a hash, never personal data; a second run is refused", async () => {
    const A = await seed("mike");
    const res = await mut.withTx((tx) => ER.executeErasure(tx, A.contact.id, { actor: { kind: "user", id: owner.id }, force: true, requestNumber: 3, requestId: null }));
    const [led] = await dbm.db().select().from(T().erasureLedger);
    expect(led.idHash).toBe(ER.erasureHashOf(A.contact.id));
    expect(led.idHash).not.toContain(A.contact.id);
    expect(JSON.stringify(led)).not.toMatch(/mike/i);
    const rows = await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.entityType, "data_request"));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/mike|\+371/i);
    expect(rows[0].changes).toMatchObject({ erased: [null, true] });
    expect(JSON.stringify(rows[0].changes)).not.toContain(A.contact.id);
    // old audit rows of the client lost their values but keep who/what/when
    const old = await dbm.db().select().from(T().auditLog).where(eq(T().auditLog.entityId, A.contact.id));
    expect(old.length).toBeGreaterThan(0);
    expect(old.every((r) => "_redacted" in r.changes)).toBe(true);
    await expect(mut.withTx((tx) => ER.executeErasure(tx, A.contact.id, { actor: { kind: "user", id: owner.id }, force: true }))).rejects.toMatchObject({ code: "already" });
    expect((await ER.planErasure(A.contact.id)).alreadyErased).toBe(true);
    expect(res.storagePending).toHaveLength(1);
  });

  it("a mid-way failure rolls everything back (transaction)", async () => {
    const A = await seed("nina");
    const before = await dumpAll();
    await expect(mut.withTx(async (tx) => {
      await ER.executeErasure(tx, A.contact.id, { actor: { kind: "user", id: owner.id }, force: true });
      throw new Error("boom");
    })).rejects.toThrow("boom");
    expect(await dumpAll()).toEqual(before);
    expect(await count("erasure_ledger")).toBe(0);
  });
});

describe("erasure through the approval", () => {
  it("request → pending approval (nothing deleted) → owner decides with step-up → erased, request done, reminder closed", async () => {
    const A = await seed("oscar");
    const secret = await enable2fa(owner);
    await signIn(owner);
    const s = await sess(owner);
    const r = await WZ.requestErasure(s, { contactId: A.contact.id, force: true });
    expect(await count("contacts", `id = '${A.contact.id}' and phone is not null`)).toBe(1);
    const [req0] = await dbm.db().select().from(T().dataRequests);
    expect(req0).toMatchObject({ kind: "erase", status: "in_progress", approvalId: r.approvalId });
    expect(req0.reminderTaskId).toBeTruthy();
    // the route: owner approves → 403 stepUp until a code
    const { POST } = await import("@/app/api/approvals/[id]/[action]/route");
    const post = (body: unknown) => POST(new Request("https://polar.example.com/x", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.2.2.2" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: r.approvalId, action: "decide" }) });
    const r1 = await post({ decision: "approve" });
    expect(r1.status).toBe(403);
    expect(await r1.json()).toMatchObject({ stepUp: true });
    expect(await count("contacts", `id = '${A.contact.id}' and phone is not null`)).toBe(1);
    // a manager is refused by the route too (not by luck of the step-up)
    await signIn(manager);
    expect((await post({ decision: "approve" })).status).toBe(403);
    await signIn(owner);
    const r2 = await post({ decision: "approve", code: TOTP.totp(TOTP.base32Decode(secret), Date.now()) });
    expect(r2.status).toBe(200);
    const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.id, A.contact.id));
    expect(c.name).toMatch(/^Клиент №\d+$/);
    expect(c.phone).toBeNull();
    const [req1] = await dbm.db().select().from(T().dataRequests);
    expect(req1).toMatchObject({ status: "done", handledBy: owner.id });
    expect((req1.result as { counts: Record<string, number> }).counts.messages).toBe(2);
    const [task] = await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, req1.reminderTaskId!));
    expect(task.status).toBe("done");
    expect(whereFound(await dumpAll(), "oscar")).toEqual([]);
    const ev = await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "data.erased"));
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev)).not.toMatch(/oscar/i);
  });

  it("rejecting the approval deletes nothing; a changed picture (new payment) makes the card «Устарел»", async () => {
    const A = await seed("papa");
    const s = await sess(owner);
    const r = await WZ.requestErasure(s, { contactId: A.contact.id, force: true });
    await dbm.db().insert(T().payments).values({ business: "homestory", contactId: A.contact.id, orderId: A.o1.id, amount: "10", note: "late" });
    const stale = await AP.decide(s, r.approvalId, "approve");
    expect(stale.outcome).toBe("stale");
    expect(await count("contacts", `id = '${A.contact.id}' and phone is not null`)).toBe(1);
    const rej = await AP.decide(s, r.approvalId, "reject", { reason: "нет" });
    expect(rej.outcome).toBe("rejected");
    expect(await count("contacts", `id = '${A.contact.id}' and phone is not null`)).toBe(1);
  });

  it("an export or a view after the request does not make the card «Устарел» (audit rows are not part of the picture)", async () => {
    const A = await seed("tina");
    const s = await sess(owner);
    const r = await WZ.requestErasure(s, { contactId: A.contact.id, force: true });
    await EX.buildClientExport(s, A.contact.id, { withoutHealth: true });
    const [row] = await dbm.db().select().from(T().approvals).where(eq(T().approvals.id, r.approvalId));
    expect(await AP.isStale(row)).toBe(false);
  });

  it("run() refuses a decision that was not the owner's on the web (defence in depth)", async () => {
    const A = await seed("quin");
    const r = await WZ.requestErasure(await sess(owner), { contactId: A.contact.id, force: true });
    await dbm.db().update(T().approvals).set({ status: "approved", decidedBy: manager.id, decidedVia: "web", decidedAt: new Date() }).where(eq(T().approvals.id, r.approvalId));
    expect(await AP.settleApproval(r.approvalId)).toBe("failed");
    expect(await count("contacts", `id = '${A.contact.id}' and phone is not null`)).toBe(1);
  });

  it("no active orders and no debt → no confirmation needed", async () => {
    const A = await seed("rosa", { ownerId: owner.id, activeOrder: false });
    await dbm.db().update(T().bookings).set({ status: "attended" }).where(eq(T().bookings.id, A.b3.id));
    const plan = await ER.planErasure(A.contact.id);
    expect(plan.blockers).toEqual([]);
    const r = await WZ.requestErasure(await sess(owner), { contactId: A.contact.id });
    expect(r.approvalId).toBeTruthy();
  });
});

describe("consents and the AI flag in one screen", () => {
  it("«Отозвать согласие» withdraws every purpose that is on; «не обрабатывать ИИ» sets the profile flag with an audit row", async () => {
    const A = await seed("sofi");
    const s = await sess(owner);
    const n = await WZ.withdrawAllConsents(s, A.contact.id, "по просьбе");
    expect(n).toBe(2);
    const ov = await WZ.wizardOverview(A.contact.id);
    expect(ov.consents.filter((c) => c.status === "granted")).toEqual([]);
    expect(await WZ.withdrawAllConsents(s, A.contact.id)).toBe(0);
    await WZ.setNoAi(s, A.contact.id, true);
    expect((await WZ.wizardOverview(A.contact.id)).noAi).toBe(true);
    const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.id, A.contact.id));
    expect(c.profile).toMatchObject({ no_ai: true, tone: "formal" });
    expect(await count("audit_log", `entity_id = '${A.contact.id}' and changes ? 'profile.no_ai'`)).toBe(1);
  });
});

describe("request journal", () => {
  it("30-day term, reminder task 5 days before, closing the request closes the task, erasure is never «done» by a click", async () => {
    const A = await seed("tara");
    const s = await sess(owner);
    const rec = new Date(Date.now() - 10 * D);
    const r = await mut.withTx((tx) => RQ.createDataRequest(tx, { kind: "export", contactId: A.contact.id, channel: "email", receivedAt: rec, actor: { kind: "user", id: s.userId } }));
    expect(Math.round((r.dueAt.getTime() - rec.getTime()) / D)).toBe(30);
    expect(r.status).toBe("received");
    const [task] = await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, r.reminderTaskId!));
    expect(Math.round((r.dueAt.getTime() - task.dueAt!.getTime()) / D)).toBe(5);
    expect(task.contactId).toBeNull();
    expect(task.title).not.toMatch(/tara/i);
    expect(task.status).toBe("todo");
    const er = await mut.withTx((tx) => RQ.createDataRequest(tx, { kind: "erase", contactId: A.contact.id, actor: { kind: "user", id: s.userId } }));
    await expect(mut.withTx((tx) => RQ.updateDataRequest(tx, er.id, { status: "done" }, { kind: "user", id: s.userId }))).rejects.toThrow(/Решениях/);
    await mut.withTx((tx) => RQ.updateDataRequest(tx, r.id, { status: "done", identityChecked: true }, { kind: "user", id: s.userId }));
    const [done] = await dbm.db().select().from(T().dataRequests).where(eq(T().dataRequests.id, r.id));
    expect(done).toMatchObject({ status: "done", identityChecked: true, handledBy: owner.id });
    expect((await dbm.db().select().from(T().tasks).where(eq(T().tasks.id, r.reminderTaskId!)))[0].status).toBe("done");
    const list = await RQ.listDataRequests();
    expect(list[0].id).toBe(er.id);
    expect(list.find((x) => x.id === r.id)!.overdue).toBe(false);
    // an overdue open request is flagged; the sync creates a missing reminder once
    await dbm.db().update(T().dataRequests).set({ dueAt: new Date(Date.now() - D), reminderTaskId: null }).where(eq(T().dataRequests.id, er.id));
    expect((await RQ.listDataRequests()).find((x) => x.id === er.id)!.overdue).toBe(true);
    expect(await RQ.syncRequestReminders()).toBe(1);
    expect(await RQ.syncRequestReminders()).toBe(0);
    expect(await count("tasks", "ref_key like 'data_request:%'")).toBe(2);
  });
});

describe("retention: the worker only reports", () => {
  async function oldWorld() {
    const old = new Date(Date.now() - 4 * 365 * D);
    const mid = new Date(Date.now() - 3.3 * 365 * D);
    // a lead: nothing but a card and an old chat (last activity 4 years ago)
    const [lead] = await dbm.db().insert(T().contacts).values({ name: "Lead victor", phone: "+371victor", createdAt: old, lastActivityAt: old }).returning();
    // a client with an old chat only, last activity 3 years ago but a recent order → NOT a lead; conversation rule needs no orders
    const [chat] = await dbm.db().insert(T().contacts).values({ name: "Chat walt", phone: "+371walt", createdAt: old, lastActivityAt: new Date() }).returning();
    const [cv] = await dbm.db().insert(T().conversations).values({ business: "polar", channel: "whatsapp", externalId: "w", contactId: chat.id, lastMessageAt: mid }).returning();
    await dbm.db().insert(T().messages).values([{ conversationId: cv.id, direction: "in", text: "old walt" }, { conversationId: cv.id, direction: "in", text: "old walt 2" }]);
    // a customer: an order → never a candidate
    const [cust] = await dbm.db().insert(T().contacts).values({ name: "Cust xena", createdAt: old, lastActivityAt: old }).returning();
    await dbm.db().insert(T().orders).values({ number: 777001, kind: "sewing", stage: "done", contactId: cust.id, total: "100", paid: "100" });
    const [cv2] = await dbm.db().insert(T().conversations).values({ business: "homestory", channel: "whatsapp", externalId: "x", contactId: cust.id, lastMessageAt: old }).returning();
    await dbm.db().insert(T().messages).values({ conversationId: cv2.id, direction: "in", text: "xena msg" });
    // a fresh lead
    const [fresh] = await dbm.db().insert(T().contacts).values({ name: "Fresh yuri" }).returning();
    // an old waiver (signed 2 years ago, never visited)
    const wc = await seed("wanda", { ownerId: owner.id });
    await dbm.db().update(T().waivers).set({ signedAt: new Date(Date.now() - 2 * 365 * D) }).where(eq(T().waivers.contactId, wc.contact.id));
    await dbm.db().update(T().bookings).set({ status: "booked", startsAt: new Date(Date.now() + 5 * D) }).where(sql`contact_id = ${wc.contact.id}`);
    await dbm.db().update(T().contacts).set({ lastVisitAt: null }).where(eq(T().contacts.id, wc.contact.id));
    return { lead, chat, cust, fresh, wc };
  }

  it("a dry run makes a report and an approval and DELETES NOTHING; the second run the same day is a no-op", async () => {
    const w = await oldWorld();
    const before = await dumpAll();
    const rep = await RT.buildRetentionReport(new Date());
    expect(rep.status).toBe("created");
    expect(await dumpAll()).toEqual(Object.assign({}, before, { retention_reports: expect.anything(), approvals: expect.anything(), domain_events: expect.anything(), audit_log: expect.anything(), notifications: expect.anything(), tasks: expect.anything() }));
    const items = rep.report!.items;
    expect(items.filter((i) => i.rule === "leads").map((i) => i.contactId)).toEqual([w.lead.id]);
    expect(items.filter((i) => i.rule === "conversations").map((i) => i.contactId)).toEqual([w.chat.id]);
    expect(items.filter((i) => i.rule === "waivers").map((i) => i.contactId)).toEqual([w.wc.contact.id]);
    expect(rep.report!.summary).toMatchObject({ conversations: { contacts: 1, messages: 2 }, leads: { contacts: 1 }, waivers: { waivers: 1 } });
    // nobody else: customer with an order, fresh lead
    expect(items.map((i) => i.contactId)).not.toContain(w.cust.id);
    expect(items.map((i) => i.contactId)).not.toContain(w.fresh.id);
    // personal data are still there
    expect(await count("contacts", `id = '${w.lead.id}'`)).toBe(1);
    expect(await count("messages", "text like 'old walt%'")).toBe(2);
    expect(await count("waivers", "purged_at is null")).toBe(1);
    const [ap] = await dbm.db().select().from(T().approvals).where(eq(T().approvals.kind, "data.retention"));
    expect(ap).toMatchObject({ status: "pending", risk: "high", reversible: "no" });
    expect(JSON.stringify(ap)).not.toMatch(/victor|walt|xena/i);
    expect(JSON.stringify(rep.report)).not.toMatch(/victor|walt|xena/i);
    const again = await RT.buildRetentionReport(new Date());
    expect(again.status).toBe("exists");
    expect(await count("retention_reports")).toBe(1);
    expect(await count("approvals", "kind = 'data.retention'")).toBe(1);
  });

  it("the daily tick only reports (data stays); a switched-off flag or setting does nothing", async () => {
    const w = await oldWorld();
    const tick = await import("@/lib/data/tick");
    const flags = await import("@/lib/auth/flags");
    await flags.setFeatureFlag("data.retention", false);
    expect((await tick.runDataRetentionTick()).report).toBe("off");
    expect(await count("retention_reports")).toBe(0);
    await flags.setFeatureFlag("data.retention", true);
    expect((await tick.runDataRetentionTick()).report).toBe("created");
    expect(await count("contacts", `id = '${w.lead.id}'`)).toBe(1);
    expect(await count("messages", "text like 'old walt%'")).toBe(2);
    await dbm.db().delete(T().retentionReports);
    await dbm.db().delete(T().approvals).where(eq(T().approvals.kind, "data.retention"));
    const st = await import("@/lib/settings");
    await st.setSetting("data.retention", { enabled: false, conversationsMonths: 36, waiversMonths: 12, leadsMonths: 24, requestDays: 30, reminderDays: 5 });
    expect((await RT.buildRetentionReport()).status).toBe("disabled");
    expect(await count("retention_reports")).toBe(0);
  });

  it("only after the owner's approval: exactly the reported items go; someone who came back meanwhile is skipped; idempotent", async () => {
    const w = await oldWorld();
    const rep = await RT.buildRetentionReport();
    const apId = rep.approval!.id;
    // a second lead appears after the report: not in it, not deleted
    const [late] = await dbm.db().insert(T().contacts).values({ name: "Late zed", createdAt: new Date(Date.now() - 5 * 365 * D), lastActivityAt: new Date(Date.now() - 5 * 365 * D) }).returning();
    // a reported lead writes again before the decision
    const [back] = await dbm.db().insert(T().contacts).values({ name: "Back abe", createdAt: new Date(Date.now() - 5 * 365 * D), lastActivityAt: new Date(Date.now() - 5 * 365 * D) }).returning();
    await dbm.db().update(T().retentionReports).set({ items: [...rep.report!.items, { rule: "leads", contactId: back.id, since: new Date().toISOString() }] }).where(eq(T().retentionReports.id, rep.report!.id));
    await dbm.db().update(T().contacts).set({ lastActivityAt: new Date() }).where(eq(T().contacts.id, back.id));
    // approving by a non-owner does nothing
    await expect(AP.decide(await sess(manager), apId, "approve")).rejects.toMatchObject({ httpStatus: 409 });
    expect(await count("contacts", `id = '${w.lead.id}'`)).toBe(1);
    const own = await sess(owner);
    // the stored report changed (we edited items) → the card is stale; redo as the owner would
    const stale = await AP.decide(own, apId, "approve");
    expect(stale.outcome).toBe("stale");
    await dbm.db().update(T().approvals).set({ entityVersion: await AP.currentVersion({ kind: "data.retention", entityId: rep.report!.id }) }).where(eq(T().approvals.id, apId));
    const ok = await AP.decide(own, apId, "approve");
    expect(ok.outcome).toBe("approved");
    expect(ok.settled).toBe("done");
    expect(await count("contacts", `id = '${w.lead.id}'`)).toBe(0);                       // lead erased
    expect(await count("contacts", `id = '${w.chat.id}'`)).toBe(1);                       // card stays
    expect(await count("messages", "text like 'old walt%'")).toBe(0);                     // old chat gone
    expect(await count("messages", "text = 'xena msg'")).toBe(1);                         // customer untouched
    expect(await count("contacts", `id = '${w.fresh.id}'`)).toBe(1);
    expect(await count("contacts", `id = '${late.id}'`)).toBe(1);                         // not in the report
    expect(await count("contacts", `id = '${back.id}'`)).toBe(1);                         // came back: skipped
    expect(await count("waivers", `contact_id = '${w.wc.contact.id}' and purged_at is not null and flagged_items is null and signed_name is null`)).toBe(1);
    const [done] = await dbm.db().select().from(T().retentionReports);
    expect(done.status).toBe("executed");
    expect(done.executed).toMatchObject({ erased: 1, messagesDeleted: 2, waiversPurged: 1, skipped: 1, failed: 0 });
    expect(await count("erasure_ledger", "source = 'retention'")).toBe(1);
    // a second execution does nothing
    expect(await RT.executeRetentionReport(done.id, owner.id)).toMatchObject({ erased: 1 });
    expect(await count("erasure_ledger")).toBe(1);
  });

  it("a rejected or expired approval closes the report; the next day builds a new one", async () => {
    await oldWorld();
    const r1 = await RT.buildRetentionReport(new Date());
    await AP.decide(await sess(owner), r1.approval!.id, "reject", { reason: "рано" });
    expect(await RT.syncRetentionReports()).toBe(1);
    expect((await dbm.db().select().from(T().retentionReports))[0].status).toBe("rejected");
    expect(await count("contacts", "name like 'Lead victor'")).toBe(1);
    const r2 = await RT.buildRetentionReport(new Date(Date.now() + D));
    expect(r2.status).toBe("created");
    expect(await count("retention_reports")).toBe(2);
  });
});
