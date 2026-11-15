/**
 * Wave 1, package 1B: comments API + rights, feed projection, history formatting, subscriptions.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let mut: typeof import("@/lib/mutate");
let fmt: typeof import("@/lib/activity/format");
let feed: typeof import("@/lib/activity/feed");
const D = () => dbm.db();
const S = () => dbm.schema;
const sp = (s: string) => s.replace(/[\s\u00a0\u202f]+/g, " ");
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");

type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, manager: U, master: U, polarMgr: U;
let contactId: string, orderId: string, convId: string;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: over.name ?? email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U) {
  cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) })
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET());
}
const P = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) });
const post = (url: string, body: unknown) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  mut = await import("@/lib/mutate");
  fmt = await import("@/lib/activity/format");
  feed = await import("@/lib/activity/feed");
  owner = await mkUser("gleb@t", { role: "owner", name: "Глеб", job: "owner" });
  manager = await mkUser("anna@t", { role: "manager", name: "Анна", job: "manager", businesses: ["homestory"] });
  master = await mkUser("igor@t", { role: "staff", name: "Игорь", job: "master", businesses: ["homestory"] });
  polarMgr = await mkUser("liga@t", { role: "manager", name: "Лига", job: "manager", businesses: ["polar"] });
  const [c] = await D().insert(S().contacts).values({ name: "Ilze", phone: "+37120000099", businesses: ["homestory"] }).returning();
  contactId = c.id;
  const [o] = await D().insert(S().orders).values({ number: 1047, kind: "sewing", contactId, total: "920.00" }).returning();
  orderId = o.id;
  const [v] = await D().insert(S().conversations).values({ business: "homestory", channel: "whatsapp", externalId: "wa-1", contactId }).returning();
  convId = v.id;
  await D().insert(S().messages).values({ conversationId: convId, direction: "in", text: "Spasibo, posmotrju večerom" });
});
afterAll(async () => { await dbm.closeDb(); });

describe("1B.6 history formatting", () => {
  it("money «920 € → 880 €», dates in SPEC §8.3, users by name, field labels from the registry", async () => {
    const { entityDef } = await import("@/lib/entities");
    const ch = fmt.formatChanges({ total: ["920.00", "880.00"], dueAt: ["2026-11-19T13:00:00.000Z", null], assigneeId: [null, manager.id], stage: ["new", "measure"] }, entityDef("order").fields, new Map([[manager.id, "Анна"]]), "order");
    const by = Object.fromEntries(ch.map((c) => [c.field, c]));
    expect(sp(`${by.total.from} → ${by.total.to}`)).toBe("920 € → 880 €");
    expect(by.total.label).toBe("Сумма");
    expect(by.dueAt.from).toBe("чт 19 ноя, 15:00");
    expect(by.dueAt.to).toBe("—");
    expect(by.assigneeId.to).toBe("Анна");
    expect(by.assigneeId.label).toBe("Ответственный");
    expect(by.stage.from).not.toBe("new");
    expect(sp(fmt.fmtMoneyValue(12345, "amountCents"))).toBe("123,45 €");
    expect(fmt.fmtWhen("2026-11-20")).toBe("пт 20 ноя");
  });
  it("summary sentences", () => {
    expect(fmt.changeSummary("create", "Задача", [])).toBe("создал(а) задачу");
    expect(fmt.changeSummary("update", "Заказ", [{ field: "total", label: "Сумма", from: "1", to: "2" }])).toBe("изменил(а) «Сумма»");
    expect(fmt.changeSummary("update", "Заказ", [1, 2, 3].map((i) => ({ field: `f${i}`, label: `F${i}`, from: "a", to: "b" })))).toBe("изменил(а) 3 поля");
  });
});

describe("1B.5 fold", () => {
  it("changes by the same person within 5 minutes fold into one item; first «from», last «to»", () => {
    const actor = { kind: "user" as const, id: "u1", name: "Анна" };
    const ch = (id: string, at: string, field: string, from: string, to: string) => ({ kind: "change" as const, id, at, actor, action: "update", summary: "", changes: [{ field, label: field, from, to }], folded: 1 });
    const out = feed.foldChanges([
      ch("3", "2026-11-15T10:44:00Z", "width", "310", "302"),
      ch("2", "2026-11-15T10:42:00Z", "height", "250", "260"),
      ch("1", "2026-11-15T10:41:00Z", "width", "320", "310"),
      ch("0", "2026-11-15T10:30:00Z", "note", "a", "b"),
    ]);
    expect(out).toHaveLength(2);
    const f = out[0] as Extract<typeof out[number], { kind: "change" }>;
    expect(f.folded).toBe(3);
    expect(f.changes.find((c) => c.field === "width")).toMatchObject({ from: "320", to: "302" });
    expect(f.changes.find((c) => c.field === "height")).toBeTruthy();
  });
});

describe("1B.1 comments API", () => {
  it("mention of a staff member without access → 422 with a clear text; with access → notification + subscription + events", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/comments/route");
    await login(owner);
    const bad = await r.POST(post("http://x", { body: "@Игорь посмотри", mentions: [master.id] }), P({ type: "order", id: orderId }));
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toMatch(/У Игорь нет доступа к заказу «Заказ №1047»/);

    const ok = await r.POST(post("http://x", { body: "@Анна проверь ширину гостиной, у меня 320, в замере 302.", mentions: [manager.id] }), P({ type: "order", id: orderId }));
    expect(ok.status).toBe(201);
    const { comment } = await ok.json();
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, manager.id));
    expect(notes.map((n) => n.kind)).toContain("mentioned");
    expect(notes[0].dedupeKey).toBe(`mention:${comment.id}`);
    expect(notes.some((n) => n.userId === owner.id)).toBe(false);
    const subs = await D().select().from(S().subscriptions).where(and(eq(S().subscriptions.entityType, "order"), eq(S().subscriptions.entityId, orderId)));
    expect(subs.map((s) => [s.userId, s.reason]).sort()).toEqual([[owner.id, "commented"], [manager.id, "mentioned"]].sort());
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.entityId, orderId));
    expect(ev.map((e) => e.name).sort()).toEqual(["comment.created", "mention.created"]);
  });

  it("replies are one level, edit 15 min, delete only before a reply, «✓ Видел» resolves the mention", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/comments/route");
    const cr = await import("@/app/api/comments/[id]/route");
    const seen = await import("@/app/api/comments/[id]/seen/route");
    await login(owner);
    const root = (await (await r.POST(post("http://x", { body: "Корень", mentions: [manager.id] }), P({ type: "order", id: orderId }))).json()).comment;
    await login(manager);
    const reply = (await (await r.POST(post("http://x", { body: "Перемерила, 302 верно.", parentId: root.id }), P({ type: "order", id: orderId }))).json()).comment;
    const reply2 = (await (await r.POST(post("http://x", { body: "ещё", parentId: reply.id }), P({ type: "order", id: orderId }))).json()).comment;
    expect(reply.parentId).toBe(root.id);
    expect(reply2.parentId).toBe(root.id);
    // the owner got a `commented` notification (watcher), not the author
    const ownerNotes = await D().select().from(S().notifications).where(and(eq(S().notifications.userId, owner.id), eq(S().notifications.kind, "commented")));
    expect(ownerNotes.length).toBeGreaterThan(0);

    await login(owner);
    const del = await cr.DELETE(new Request("http://x", { method: "DELETE" }), P({ id: root.id }));
    expect(del.status).toBe(200); // owner may moderate
    await login(manager);
    // someone else's comment
    const notMine = await cr.PATCH(new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "x" }) }), P({ id: root.id }));
    expect([403, 409]).toContain(notMine.status);
    // own reply: edit ok
    const ed = await cr.PATCH(new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "Перемерила: 302." }) }), P({ id: reply.id }));
    expect(ed.status).toBe(200);
    // older than 15 min → 409
    await D().update(S().comments).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(eq(S().comments.id, reply.id));
    const late = await cr.PATCH(new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "поздно" }) }), P({ id: reply.id }));
    expect(late.status).toBe(409);

    // a comment with a reply cannot be deleted by its author (non-owner)
    const top = (await (await r.POST(post("http://x", { body: "Вопрос" }), P({ type: "order", id: orderId }))).json()).comment;
    await login(owner);
    await r.POST(post("http://x", { body: "Ответ", parentId: top.id }), P({ type: "order", id: orderId }));
    await login(manager);
    const noDel = await cr.DELETE(new Request("http://x", { method: "DELETE" }), P({ id: top.id }));
    expect(noDel.status).toBe(409);
    expect((await noDel.json()).error).toMatch(/ответили/);

    // ✓ Видел by Anna on the root mention
    const s1 = await seen.POST(new Request("http://x", { method: "POST" }), P({ id: root.id }));
    expect(s1.status).toBe(200);
    await seen.POST(new Request("http://x", { method: "POST" }), P({ id: root.id }));
    const [row] = await D().select().from(S().comments).where(eq(S().comments.id, root.id));
    expect(row.seenBy).toEqual([manager.id]);
    const [n] = await D().select().from(S().notifications).where(and(eq(S().notifications.userId, manager.id), eq(S().notifications.dedupeKey, `mention:${root.id}`)));
    expect(n.resolvedAt).toBeTruthy();
  });

  it("rights: another business → 404, viewer cannot comment, staff only on own objects, no session → 401", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/comments/route");
    await login(polarMgr);
    expect((await r.POST(post("http://x", { body: "hi" }), P({ type: "order", id: orderId }))).status).toBe(404);
    const viewer = await mkUser("v@t", { role: "viewer", name: "Вера" });
    await login(viewer);
    expect((await r.POST(post("http://x", { body: "hi" }), P({ type: "order", id: orderId }))).status).toBe(403);
    await login(master);
    expect((await r.POST(post("http://x", { body: "hi" }), P({ type: "order", id: orderId }))).status).toBe(404);
    await D().update(S().orders).set({ assigneeId: master.id }).where(eq(S().orders.id, orderId));
    expect((await r.POST(post("http://x", { body: "Замерил" }), P({ type: "order", id: orderId }))).status).toBe(201);
    await D().update(S().orders).set({ assigneeId: null }).where(eq(S().orders.id, orderId));
    cookieValue = "";
    expect((await r.POST(post("http://x", { body: "hi" }), P({ type: "order", id: orderId }))).status).toBe(401);
    expect((await r.POST(post("http://x", { body: "hi" }), P({ type: "nope", id: orderId }))).status).toBe(401);
    await login(owner);
    expect((await r.POST(post("http://x", { body: "hi" }), P({ type: "nope", id: orderId }))).status).toBe(404);
    expect((await r.POST(post("http://x", { body: "   " }), P({ type: "order", id: orderId }))).status).toBe(422);
  });

  it("# references are stored and show in «Связано» of the other object", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/comments/route");
    const rel = await import("@/app/api/entities/[type]/[id]/related/route");
    const [t] = await D().insert(S().tasks).values({ title: "Заказать ткань", createdBy: owner.id, business: "homestory" }).returning();
    await login(owner);
    await r.POST(post("http://x", { body: "см. #Заказ №1047", refs: [{ type: "order", id: orderId }] }), P({ type: "task", id: t.id }));
    const res = await (await rel.GET(new Request("http://x"), P({ type: "order", id: orderId }))).json();
    expect(res.items.map((x: { type: string; id: string }) => `${x.type}:${x.id}`)).toEqual([`task:${t.id}`]);
  });
});

describe("1B.5 feed projection", () => {
  it("order feed: comments with replies, folded changes, client messages from `messages` by contact; cursor of 50", async () => {
    const actor = mut.userActor(manager.id);
    await mut.withTx(async (tx) => {
      await mut.mutate(tx, { entityType: "order", entityId: orderId, actor, changes: { total: ["920.00", "900.00"] } });
      await mut.mutate(tx, { entityType: "order", entityId: orderId, actor, changes: { total: ["900.00", "880.00"], address: ["", "Brīvības 1"] } });
      await mut.mutate(tx, { entityType: "order", entityId: orderId, action: "read_c3", actor, changes: {} });
    });
    const r = await import("@/app/api/entities/[type]/[id]/activity/route");
    await login(owner);
    const page = await (await r.GET(new Request("http://x/?filter=all"), P({ type: "order", id: orderId }))).json();
    const kinds = new Set(page.items.map((i: { kind: string }) => i.kind));
    expect(kinds.has("comment")).toBe(true);
    expect(kinds.has("change")).toBe(true);
    expect(kinds.has("client_message")).toBe(true);
    expect(page.has).toMatchObject({ comments: true, changes: true, client: true, auto: false });
    const change = page.items.find((i: { kind: string }) => i.kind === "change");
    expect(change.folded).toBe(2);
    const total = change.changes.find((c: { field: string }) => c.field === "total");
    expect(sp(`${total.from} → ${total.to}`)).toBe("920 € → 880 €");
    expect(page.items.some((i: { action?: string }) => i.action === "read_c3")).toBe(false);
    const msg = page.items.find((i: { kind: string }) => i.kind === "client_message");
    expect(msg).toMatchObject({ text: "Spasibo, posmotrju večerom", direction: "in", href: `/inbox/${convId}` });
    expect(msg.actor.name).toBe("Ilze");
    const withReplies = page.items.find((i: { kind: string; replies?: unknown[] }) => i.kind === "comment" && (i.replies?.length ?? 0) > 1);
    expect(withReplies).toBeTruthy();
    // client filter only
    const cl = await (await r.GET(new Request("http://x/?filter=client"), P({ type: "order", id: orderId }))).json();
    expect(cl.items.every((i: { kind: string }) => i.kind === "client_message")).toBe(true);
    // staff (master) does not see client messages even on an own order
    await D().update(S().orders).set({ assigneeId: master.id }).where(eq(S().orders.id, orderId));
    await login(master);
    const st = await (await r.GET(new Request("http://x/?filter=all"), P({ type: "order", id: orderId }))).json();
    expect(st.items.some((i: { kind: string }) => i.kind === "client_message")).toBe(false);
    await D().update(S().orders).set({ assigneeId: null }).where(eq(S().orders.id, orderId));
  });

  it("cursor pages of 50 without losing or repeating items", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Много комментариев", createdBy: owner.id }).returning();
    const base = Date.now() - 3600_000;
    await D().insert(S().comments).values(Array.from({ length: 120 }, (_, i) => ({ entityType: "task", entityId: t.id, authorId: owner.id, body: `c${i}`, createdAt: new Date(base + i * 1000) })));
    const { activityFeed } = feed;
    const s = await auth.sessionFromUser(owner);
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const p: Awaited<ReturnType<typeof activityFeed>> = await activityFeed(s, { type: "task", id: t.id }, { filter: "comments", cursor });
      for (const i of p.items) { expect(seen.has(i.id)).toBe(false); seen.add(i.id); }
      cursor = p.nextCursor; pages++;
      if (pages === 1) expect(p.items).toHaveLength(50);
    } while (cursor && pages < 10);
    expect(seen.size).toBe(120);
    expect(pages).toBe(3);
  });
});

describe("1B.7 subscriptions", () => {
  it("Следить / Не следить; muted stays muted after a later mention; watchers list", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/subscription/route");
    const subs = await import("@/lib/activity/subscriptions");
    await login(manager);
    let st = await (await r.DELETE(new Request("http://x", { method: "DELETE" }), P({ type: "order", id: orderId }))).json();
    expect(st).toMatchObject({ watching: false, muted: true });
    expect(await subs.subscribersOf({ type: "order", id: orderId })).not.toContain(manager.id);
    await mut.withTx((tx) => subs.subscribe(tx, manager.id, { type: "order", id: orderId }, "mentioned"));
    expect(await subs.subscribersOf({ type: "order", id: orderId })).not.toContain(manager.id);
    st = await (await r.POST(new Request("http://x", { method: "POST" }), P({ type: "order", id: orderId }))).json();
    expect(st.watching).toBe(true);
    expect(st.watchers.map((w: { name: string }) => w.name)).toContain("Анна");
    expect(await subs.subscribersOf({ type: "order", id: orderId })).toContain(manager.id);
    await login(polarMgr);
    expect((await r.GET(new Request("http://x"), P({ type: "order", id: orderId }))).status).toBe(404);
  });

  it("mentionable: people without access are marked", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/mentionable/route");
    await login(owner);
    const res = await (await r.GET(new Request("http://x/?q="), P({ type: "order", id: orderId }))).json();
    const by = Object.fromEntries(res.items.map((u: { name: string; job: string }) => [u.name, u.job]));
    expect(by["Анна"]).toBe("manager");
    expect(by["Игорь"]).toBe("no_access");
    expect(by["Лига"]).toBe("no_access");
  });
});

describe("1B.5 fold files", () => {
  it("a series of photos by one person within 5 minutes is one feed item", () => {
    const actor = { kind: "user" as const, id: "u1", name: "Игорь" };
    const att = (id: string) => ({ id, name: id, mime: "image/jpeg", bytes: 1, kind: "image" as const, tag: null, label: null, url: "", thumbUrl: null, origin: "files" as const, commentId: null, checklistItemId: null, createdAt: "", createdBy: null, canDelete: false });
    const it = (id: string, at: string) => ({ kind: "attachment" as const, id, at, actor, attachment: att(id) });
    const out = feed.foldChanges([it("3", "2026-11-15T10:03:00Z"), it("2", "2026-11-15T10:02:00Z"), it("1", "2026-11-15T10:01:00Z"), it("0", "2026-11-15T09:00:00Z")]);
    expect(out).toHaveLength(2);
    expect((out[0] as { more?: unknown[] }).more).toHaveLength(2);
  });
});
