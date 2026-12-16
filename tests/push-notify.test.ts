/** 0058: VAPID keys (server-side, encrypted), subscriptions, web push payload without client message text, quiet hours, the generic hook, the tab counter poll. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, randomBytes, verify, type ECDH } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let push: typeof import("@/lib/push/deliver");
let wp: typeof import("@/lib/push/webpush");
let vap: typeof import("@/lib/push/vapid");

type Call = { url: string; headers: Record<string, string>; body: Buffer };
const calls: Call[] = [];
let status = 201;
const fakeFetch = (async (url: string, init: RequestInit) => {
  calls.push({ url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
  return new Response(null, { status });
}) as unknown as typeof fetch;

/** What a phone does with the push message (RFC 8291). */
function decrypt(body: Buffer, ua: ECDH, authSecret: Buffer): unknown {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  const secret = ua.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", secret, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return JSON.parse(plain.subarray(0, plain.length - 1).toString());
}

const phone = () => { const ecdh = createECDH("prime256v1"); ecdh.generateKeys(); const authSecret = randomBytes(16); return { ecdh, authSecret, p256dh: ecdh.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") }; };
let ua = phone();
let me: { id: string };
const mkUser = async (email: string, over: Record<string, unknown> = {}) =>
  (await dbm.db().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role: "manager", job: "manager", passwordHash: "x", businesses: ["polar", "homestory"], ...over } as never).returning())[0];
const subscribe = (userId: string, endpoint = "https://push.example.net/send/abc") =>
  dbm.db().insert(dbm.schema.pushSubscriptions).values({ userId, endpoint, p256dh: ua.p256dh, auth: ua.auth });

/** A conversation of `business` with a client and the notification the inbox writes for it. The notification body and the message carry the private text on purpose. */
async function inbound(business: "polar" | "homestory", kind = "new_message", userId = me.id, clientName = "Илзе Берзиня") {
  const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: clientName } as never).returning();
  const [cv] = await dbm.db().insert(dbm.schema.conversations).values({ business, channel: "whatsapp", externalId: `371${Math.floor(Math.random() * 1e8)}`, contactId: c.id, lastPreview: SECRET } as never).returning();
  const [n] = await dbm.db().insert(dbm.schema.notifications).values({ userId, kind: kind as never, entityType: "conversation", entityId: cv.id, title: `Илзе: ${SECRET}`, body: SECRET } as never).returning();
  return n.id;
}
const SECRET = "у меня давление и аллергия, можно в купель?";

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  auth = await import("@/lib/auth"); push = await import("@/lib/push/deliver"); wp = await import("@/lib/push/webpush"); vap = await import("@/lib/push/vapid");
  wp.setPushFetch(fakeFetch);
});
afterAll(async () => { wp.setPushFetch(null); await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); vap.clearVapidCache(); calls.length = 0; status = 201; ua = phone();
  me = await mkUser("anna@t.l");
  box.s = await auth.sessionFromUser(me as never);
});

describe("VAPID keys", () => {
  it("are generated once on the server and stored encrypted", async () => {
    const a = await vap.vapid();
    vap.clearVapidCache();
    const b = await vap.vapid();
    expect(b.publicB64).toBe(a.publicB64);
    expect(Buffer.from(a.publicB64, "base64url")).toHaveLength(65);
    const rows = (await dbm.db().execute(sql`select value::text as v from settings where key = 'push.vapid'`)) as unknown as { v: string }[];
    expect(rows).toHaveLength(1);
    const d = (a.privateKey.export({ format: "jwk" }) as { d: string }).d;
    expect(rows[0].v).not.toContain(d);
    expect(rows[0].v).not.toContain(a.publicB64);
  });
  it("sign a verifiable ES256 token for the push service of the endpoint", async () => {
    const h = await wp.vapidAuthorization("https://push.example.net/send/abc", 1_800_000_000_000);
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h)!;
    expect(m).toBeTruthy();
    const pub = Buffer.from(m[4], "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3], "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(m[2], "base64url").toString())).toMatchObject({ aud: "https://push.example.net", exp: 1_800_000_000 + 12 * 3600 });
  });
});

describe("encryption", () => {
  it("the phone can decrypt what we send (aes128gcm, RFC 8291)", () => {
    const body = wp.encryptPayload(Buffer.from(JSON.stringify({ title: "Привет", n: 1 })), ua.p256dh, ua.auth);
    expect(decrypt(body, ua.ecdh, ua.authSecret)).toEqual({ title: "Привет", n: 1 });
    expect(body.readUInt32BE(16)).toBe(4096);
  });
  it("rejects broken keys", () => {
    expect(() => wp.encryptPayload(Buffer.from("x"), "AAAA", ua.auth)).toThrow();
  });
});

describe("the push of a notification", () => {
  it("Polar: «Новое сообщение · Polar», the client's name only — never the text", async () => {
    await subscribe(me.id);
    const id = await inbound("polar");
    expect(await push.deliverPush(id)).toBe("sent");
    expect(calls).toHaveLength(1);
    const msg = decrypt(calls[0].body, ua.ecdh, ua.authSecret) as { title: string; body: string; url: string; kind: string };
    expect(msg.title).toBe("Новое сообщение · Polar");
    expect(msg.body).toBe("Илзе Берзиня");
    const everything = JSON.stringify(msg) + JSON.stringify(calls[0].headers) + calls[0].url;
    for (const w of ["давление", "аллерги", "купель", SECRET]) expect(everything).not.toContain(w);
    expect(msg.url).toMatch(/^\/inbox\/[0-9a-f-]{36}$/); // opens the conversation
    expect(calls[0].headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: "3600" });
    expect(calls[0].headers.Authorization).toMatch(/^vapid t=/);
  });
  it("HomeStory, assignment and lead have their own fixed titles; Latvian users get Latvian", async () => {
    await subscribe(me.id);
    const t1 = await inbound("homestory", "conversation_assigned");
    const t2 = await inbound("homestory", "lead");
    await push.deliverPush(t1); await push.deliverPush(t2);
    const [m1, m2] = calls.map((c) => decrypt(c.body, ua.ecdh, ua.authSecret) as { title: string });
    expect(m1.title).toBe("Вам назначена переписка · HomeStory");
    expect(m2.title).toBe("Новая заявка · HomeStory");
    await dbm.db().update(dbm.schema.users).set({ locale: "lv" }).where(eq(dbm.schema.users.id, me.id));
    calls.length = 0;
    await push.deliverPush(await inbound("polar"));
    expect((decrypt(calls[0].body, ua.ecdh, ua.authSecret) as { title: string }).title).toBe("Jauna ziņa · Polar");
  });
  it("one push per notification; kinds that are not eligible are not pushed", async () => {
    await subscribe(me.id);
    const id = await inbound("polar");
    expect(await push.deliverPush(id)).toBe("sent");
    expect(await push.deliverPush(id)).toBe("already");
    expect(await push.deliverPush(await inbound("polar", "commented"))).toBe("skipped");
    expect(calls).toHaveLength(1);
  });
  it("no subscription: nothing happens and the notification stays unpushed", async () => {
    const id = await inbound("polar");
    expect(await push.deliverPush(id)).toBe("no_subscription");
    expect((await dbm.db().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.id, id)))[0].pushedAt).toBeNull();
  });
  it("quiet hours (Europe/Riga): no push at night, a push in the day", async () => {
    await subscribe(me.id);
    await dbm.db().update(dbm.schema.users).set({ quietHours: { from: "22:00", to: "08:00" } }).where(eq(dbm.schema.users.id, me.id));
    const id = await inbound("polar");
    expect(await push.deliverPush(id, new Date("2026-12-16T21:30:00Z"))).toBe("skipped"); // 23:30 Riga
    expect(await push.deliverPush(id, new Date("2026-12-16T04:00:00Z"))).toBe("skipped"); // 06:00 Riga
    expect(calls).toHaveLength(0);
    expect(await push.deliverPush(id, new Date("2026-12-16T10:00:00Z"))).toBe("sent"); // 12:00 Riga
    expect(calls).toHaveLength(1);
  });
  it("notify modes: «only mentions and assignments» pushes assignments but not messages; hourly never", async () => {
    await subscribe(me.id);
    await dbm.db().update(dbm.schema.users).set({ notifyMode: "important" }).where(eq(dbm.schema.users.id, me.id));
    expect(await push.deliverPush(await inbound("polar", "new_message"))).toBe("skipped");
    expect(await push.deliverPush(await inbound("polar", "conversation_assigned"))).toBe("sent");
    await dbm.db().update(dbm.schema.users).set({ notifyMode: "hourly" }).where(eq(dbm.schema.users.id, me.id));
    expect(await push.deliverPush(await inbound("polar", "conversation_assigned"))).toBe("skipped");
  });
  it("a dead subscription (410) is deleted; a refusing service keeps it and counts the failure", async () => {
    await subscribe(me.id);
    status = 500;
    const id = await inbound("polar");
    expect(await push.deliverPush(id)).toBe("error");
    const [s] = await dbm.db().select().from(dbm.schema.pushSubscriptions);
    expect(s.failCount).toBe(1);
    expect((await dbm.db().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.id, id)))[0].pushedAt).toBeNull(); // may be retried
    status = 410;
    expect(await push.deliverPush(id)).toBe("error");
    expect(await dbm.db().select().from(dbm.schema.pushSubscriptions)).toHaveLength(0);
  });
  it("a disabled person gets nothing", async () => {
    await subscribe(me.id);
    await dbm.db().update(dbm.schema.users).set({ active: false }).where(eq(dbm.schema.users.id, me.id));
    expect(await push.deliverPush(await inbound("polar"))).toBe("skipped");
  });
});

describe("the generic hook", () => {
  it("notify() + deliver() — the path every package uses — pushes a new_message to the phone", async () => {
    await subscribe(me.id);
    const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: "Рута" } as never).returning();
    const [cv] = await dbm.db().insert(dbm.schema.conversations).values({ business: "polar", channel: "whatsapp", externalId: "37120000001", contactId: c.id } as never).returning();
    const { notify, deliverMany } = await import("@/lib/notify");
    const { withTx } = await import("@/lib/mutate");
    const ids = await withTx((tx) => notify(tx, { to: me.id, kind: "new_message" as never, entity: { type: "conversation", id: cv.id }, title: SECRET, body: SECRET }));
    await deliverMany(ids);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(decrypt(calls[0].body, ua.ecdh, ua.authSecret))).toContain("Рута");
    // the Telegram-side deliverMany (used by services that call it directly) pushes too, once
    const ids2 = await withTx((tx) => notify(tx, { to: me.id, kind: "lead" as never, entity: { type: "conversation", id: cv.id }, title: SECRET }));
    await (await import("@/lib/notify/telegram")).deliverMany(ids2);
    expect(calls).toHaveLength(2);
  });
});

describe("mig-all: a client message reaches the phone, not Telegram", () => {
  it("ingestInbound → `lead` / `new_message` rows are pushed at once; Telegram skips them (and the hourly digest too)", async () => {
    await subscribe(me.id);
    const { NOTIFICATION_KINDS } = await import("@/lib/db/schema");
    expect(NOTIFICATION_KINDS).toEqual(expect.arrayContaining(["new_message", "conversation_assigned", "lead", "lead_unrouted"]));
    const tg = await import("@/lib/notify/telegram");
    const at = new Date("2026-12-14T10:00:00Z");
    for (const mode of ["instant", "important", "hourly"]) {
      expect(tg.deliveryDecision({ notifyMode: mode, quietHours: null } as never, "new_message", at)).toBe("skip");
      expect(tg.deliveryDecision({ notifyMode: mode, quietHours: null } as never, "lead", at)).toBe("skip");
    }
    expect(tg.deliveryDecision({ notifyMode: "important", quietHours: null } as never, "conversation_assigned", at)).toBe("send");
    expect(tg.deliveryDecision({ notifyMode: "instant", quietHours: null } as never, "lead_unrouted", at)).toBe("send");
    // the owner is the only one: a new Polar client writes in working hours → a `lead` row for the owner, pushed now, no client text
    await dbm.db().update(dbm.schema.users).set({ role: "owner", job: "owner" } as never).where(eq(dbm.schema.users.id, me.id));
    const { ingestInbound } = await import("@/lib/crm/service");
    await ingestInbound({ business: "polar", channel: "whatsapp", threadId: "37129990001", contact: { name: "Рута", phone: "+37129990001" }, text: SECRET, externalMessageId: "wa:push-1", at: new Date() });
    const rows = await dbm.db().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.userId, me.id));
    const lead = rows.find((r) => r.kind === "lead")!;
    expect(lead).toBeTruthy();
    expect(lead.deliveredTgAt).toBeNull();
    expect(JSON.stringify(lead)).not.toContain("давление");
    const pushedNow = calls.length;
    expect(pushedNow).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(calls.map((c) => decrypt(c.body, ua.ecdh, ua.authSecret)))).not.toContain("давление");
  });
});

describe("subscribe API", () => {
  const sub = (b: unknown, m = "POST") => import("@/app/api/push/subscribe/route").then((r) => (m === "POST" ? r.POST : r.DELETE)(new Request("https://polar.example.com/api/push/subscribe", { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify(b) })));
  it("saves the phone, sends one welcome push (title only), moves the phone to the person who signs in", async () => {
    const ep = "https://push.example.net/send/phone1";
    expect((await sub({ endpoint: ep, keys: { p256dh: ua.p256dh, auth: ua.auth } })).status).toBe(200);
    expect(await push.subscriptionCount(me.id)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(decrypt(calls[0].body, ua.ecdh, ua.authSecret)).toMatchObject({ title: "Уведомления включены" });
    expect((await sub({ endpoint: ep, keys: { p256dh: ua.p256dh, auth: ua.auth } })).status).toBe(200);
    expect(calls).toHaveLength(1); // not again for the same phone
    const other = await mkUser("ev@t.l");
    box.s = await auth.sessionFromUser(other as never);
    await sub({ endpoint: ep, keys: { p256dh: ua.p256dh, auth: ua.auth } });
    expect(await push.subscriptionCount(me.id)).toBe(0);
    expect(await push.subscriptionCount(other.id)).toBe(1);
    // a person cannot remove somebody else's phone
    box.s = await auth.sessionFromUser(me as never);
    await sub({ endpoint: ep }, "DELETE");
    expect(await push.subscriptionCount(other.id)).toBe(1);
    box.s = await auth.sessionFromUser(other as never);
    await sub({ endpoint: ep }, "DELETE");
    expect(await push.subscriptionCount(other.id)).toBe(0);
  });
  it("refuses a non-https or malformed endpoint", async () => {
    expect((await sub({ endpoint: "http://push.example.net/x", keys: { p256dh: ua.p256dh, auth: ua.auth } })).status).toBe(422);
    expect((await sub({ endpoint: "nonsense", keys: { p256dh: ua.p256dh, auth: ua.auth } })).status).toBe(422);
  });
  it("the key endpoint gives the public key and whether this person is subscribed", async () => {
    const { GET } = await import("@/app/api/push/key/route");
    const r1 = await (await GET()).json();
    expect(r1.publicKey).toBe((await vap.vapid()).publicB64);
    expect(r1.subscribed).toBe(false);
    await subscribe(me.id);
    expect((await (await GET()).json()).subscribed).toBe(true);
  });
});

describe("the counter behind the tab title", () => {
  it("counts open conversations that wait for an answer in the person's businesses; no text", async () => {
    const mk = async (business: "polar" | "homestory", unread: number, status = "open") => {
      const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: "К" } as never).returning();
      await dbm.db().insert(dbm.schema.conversations).values({ business, channel: "whatsapp", externalId: `x${Math.random()}`, contactId: c.id, unread, status, lastPreview: SECRET } as never);
    };
    await mk("polar", 2); await mk("homestory", 1); await mk("homestory", 0); await mk("polar", 3, "closed");
    const { GET } = await import("@/app/api/inbox/unread/route");
    const call = (cookie?: string) => GET(new Request("https://polar.example.com/api/inbox/unread", { headers: cookie ? { cookie } : {} }));
    const all = await (await call()).json();
    expect(all.count).toBe(2);
    expect(all.latest).toMatch(/^\d{4}-/);
    expect(JSON.stringify(all)).not.toContain("давление");
    expect((await (await call("gp_scope=polar")).json()).count).toBe(1);
    box.s = await auth.sessionFromUser((await mkUser("viewer@t.l", { role: "viewer" })) as never);
    expect(await (await call()).json()).toEqual({ count: 0, latest: null });
  });
});
