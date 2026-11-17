/** 5E test helpers: a database with the 5E tables and a full client fixture (every table that can hold a client, with a marker in every personal field). */
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db, schema } from "@/lib/db";
import { resetW4c } from "./w4c-setup";

export async function resetW5e() {
  await resetW4c();
  await db().execute(sql`truncate data_requests, retention_reports, erasure_ledger, settings restart identity cascade`);
}

export const iso = (d: Date) => d.toISOString();
let seq = 0;

/** Marker words (lower case) that must not survive an erasure in ANY table. */
export const markers = (tag: string) => [tag.toLowerCase()];

export type Fixture = Awaited<ReturnType<typeof seedClient>>;

/**
 * One client with data in every table. `tag` is a unique ASCII word put into every personal field
 * (name, phone, e-mail, messenger, address, notes, message texts, payment notes, raw payloads, file labels…).
 */
export async function seedClient(tag: string, opts: { ownerId: string; activeOrder?: boolean; storageDir?: string } = { ownerId: "" }) {
  const S = schema, q = db();
  const now = new Date();
  const n = ++seq;
  const { putObject } = await import("@/lib/storage");
  const { grantConsent } = await import("@/lib/consent/service");
  const { signWaiver } = await import("@/lib/health/service");
  const { withTx, mutate } = await import("@/lib/mutate");

  const [contact] = await q.insert(S.contacts).values({
    name: `Client ${tag}`, phone: `+371${tag}`, email: `${tag}@mail.test`, igUsername: `${tag}_ig`, igUserId: `igid${tag}`, telegramId: `tg${tag}`, telegramUsername: `${tag}_tg`,
    address: `${tag} street 1`, note: `note about ${tag}`, tags: [`vip-${tag}`], profile: { team_note: `team ${tag}`, tone: "formal" }, birthday: "1990-05-05",
    altegioClientId: `alt-${tag}`, businesses: ["polar", "homestory"], language: "ru", consent: { whatsapp: iso(now) }, visits: 3, ltv: "650.00",
    lastActivityAt: now,
  }).returning();
  const [conv] = await q.insert(S.conversations).values({ business: "polar", channel: "whatsapp", externalId: `ext-${tag}`, contactId: contact.id, lastPreview: `preview ${tag}` }).returning();
  await q.insert(S.messages).values([
    { conversationId: conv.id, direction: "in", text: `hello from ${tag}`, attachments: [{ url: `https://cdn.example/${tag}.jpg`, mime: "image/jpeg" }] },
    { conversationId: conv.id, direction: "out", text: `reply to ${tag}` },
  ]);
  const [deal] = await q.insert(S.deals).values({ business: "homestory", contactId: contact.id, title: `Deal of ${tag}`, stage: "won", status: "won", value: "1000.00", lostReason: `reason ${tag}` }).returning();
  const [dealOpen] = await q.insert(S.deals).values({ business: "polar", contactId: contact.id, title: `Lead ${tag}`, stage: "new", status: "lost", value: "0", lostReason: `nope ${tag}` }).returning();
  const base = 9000 + n * 10;
  const active = opts.activeOrder !== false;
  const [o1] = await q.insert(S.orders).values({
    number: base + 1, kind: "sewing", stage: active ? "in_work" : "done", contactId: contact.id, dealId: deal.id, address: `${tag} order street`, note: `order note ${tag}`,
    items: [{ room: "Living", windows: 2, kind: "curtain", price: 1000, note: `window note ${tag}` }], total: "1000.00", prepaid: "400.00", paid: active ? "400.00" : "1000.00", completedAt: active ? null : now,
  }).returning();
  const [o2] = await q.insert(S.orders).values({ number: base + 2, kind: "sewing", stage: "cancelled", contactId: contact.id, address: `${tag} cancelled`, note: `cn ${tag}`, items: [], total: "0" }).returning();
  const [o3] = await q.insert(S.orders).values({ number: base + 3, kind: "cleaning", stage: "done", contactId: contact.id, total: "200.00", paid: "200.00", address: `${tag} dc`, note: `dc ${tag}`, items: [], completedAt: now }).returning();
  const [q1] = await q.insert(S.quotes).values({ orderId: o1.id, dealId: deal.id, number: `Q-${base}-1`, status: "sent", token: `tok-${tag}-1`, lines: [{ title: "Curtain", qty: 1, unit: "pcs", price: 1000 }], sentAt: now }).returning();
  const [q2] = await q.insert(S.quotes).values({ orderId: o2.id, number: `Q-${base}-2`, status: "draft", token: `tok-${tag}-2`, lines: [{ title: "Draft", qty: 1, unit: "pcs", price: 10 }] }).returning();
  const [p1] = await q.insert(S.payments).values({ business: "homestory", contactId: contact.id, orderId: o1.id, dealId: deal.id, amount: "400.00", kind: "prepay", method: "card", note: `paid by ${tag}`, paidAt: new Date(now.getTime() - 5 * 86_400_000) }).returning();
  const [p2] = await q.insert(S.payments).values({ business: "homestory", contactId: contact.id, orderId: o3.id, amount: "200.00", kind: "payment", method: "cash", note: `cash ${tag}`, paidAt: new Date(now.getTime() - 9 * 86_400_000) }).returning();
  const [b1] = await q.insert(S.bookings).values({ id: `b${seq}-1-${randomUUID().slice(0, 8)}`, startsAt: new Date(now.getTime() - 20 * 86_400_000), serviceTitle: "Cold plunge", status: "attended", amount: "50.00", clientHash: `hash-${tag}`, raw: { client: { name: tag } }, contactId: contact.id }).returning();
  const [b2] = await q.insert(S.bookings).values({ id: `b${seq}-2-${randomUUID().slice(0, 8)}`, startsAt: new Date(now.getTime() - 30 * 86_400_000), serviceTitle: "Sauna", status: "attended", amount: "0", clientHash: `hash2-${tag}`, raw: { client: { phone: tag } }, contactId: contact.id }).returning();
  const [b3] = await q.insert(S.bookings).values({ id: `b${seq}-3-${randomUUID().slice(0, 8)}`, startsAt: new Date(now.getTime() + 10 * 86_400_000), serviceTitle: "Future", status: "booked", amount: "0", clientHash: `hash3-${tag}`, raw: { x: tag }, contactId: contact.id }).returning();
  const [ps1] = await q.insert(S.passes).values({ contactId: contact.id, title: "10 sessions", sessionsTotal: 10, price: "100.00" }).returning();
  const [ps2] = await q.insert(S.passes).values({ contactId: contact.id, title: "Free pass", price: "0" }).returning();
  const [fb] = await q.insert(S.feedback).values({ business: "polar", contactId: contact.id, rating: 5, text: `feedback ${tag}` }).returning();
  await withTx(async (tx) => {
    await grantConsent(tx, contact.id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", evidence: { note: `said yes ${tag}` }, actor: { kind: "user", id: opts.ownerId } });
    await signWaiver(tx, { contactId: contact.id, items: ["pressure"], note: `my note ${tag}`, signedName: `Name ${tag}`, ipHash: `ip-${tag}`, actor: { kind: "client_link", id: "l1" } });
  });
  await q.insert(S.activities).values([{ contactId: contact.id, kind: "note", text: `activity ${tag}` }, { contactId: contact.id, kind: "message", text: `msg ${tag}` }]);
  const [t1] = await q.insert(S.tasks).values({ title: `Call ${tag}`, description: `about ${tag}`, contactId: contact.id, draft: `draft for ${tag}` }).returning();
  const [t2] = await q.insert(S.tasks).values({ title: `Measure for ${tag}`, orderId: o1.id }).returning();
  await q.insert(S.comments).values([{ entityType: "contact", entityId: contact.id, authorId: opts.ownerId, body: `comment ${tag}` }, { entityType: "order", entityId: o1.id, authorId: opts.ownerId, body: `order comment ${tag}` }]);
  const key = `att/test/${randomUUID()}.txt`;
  await putObject(key, Buffer.from(`secret file of ${tag}`), "text/plain");
  const [asset] = await q.insert(S.assets).values({ kind: "document", storageKey: key, mime: "text/plain", bytes: 20 + tag.length, visibility: "private", originalName: `../../evil-${tag}.sh`, description: `desc ${tag}`, dataClass: "C2" }).returning();
  await q.insert(S.attachments).values({ assetId: asset.id, entityType: "order", entityId: o1.id, label: `label ${tag}`, tag: "measure" });
  await q.insert(S.clientLinks).values({ tokenHash: `hash-link-${tag}`, purpose: "order", refType: "order", refId: o1.id, contactId: contact.id, data: { who: tag } });
  const [ap] = await q.insert(S.approvals).values({ kind: "quote.send", entityType: "quote", entityId: q1.id, title: `Send quote to ${tag}`, summary: `sum ${tag}`, payload: { to: tag }, preview: { text: tag }, status: "pending" }).returning();
  await q.insert(S.notifications).values({ userId: opts.ownerId, kind: "watcher_update", entityType: "contact", entityId: contact.id, title: `Ping ${tag}`, body: tag });
  await q.insert(S.subscriptions).values({ userId: opts.ownerId, entityType: "contact", entityId: contact.id, reason: "manual" });
  await q.insert(S.aiRuns).values({ agentKey: "reply_draft", mode: "ai", status: "succeeded", contactIds: [contact.id], input: { text: `input ${tag}` }, output: { text: `output ${tag}` }, error: `err ${tag}`, model: "m", costCents: 2 });
  await q.insert(S.automationRuns).values({ ruleKey: "x.rule", triggerKind: "event", contactId: contact.id, status: "succeeded", steps: [{ action: "msg", status: "ok", output: tag, at: iso(now) }], idempotencyKey: `idem-${randomUUID()}`, reason: `why ${tag}` });
  await withTx((tx) => mutate(tx, { entityType: "contact", entityId: contact.id, actor: { kind: "user", id: opts.ownerId }, changes: { name: [`Old ${tag}`, `New ${tag}`], phone: [null, `+371${tag}`] } }));
  await withTx((tx) => mutate(tx, { entityType: "payment", entityId: p1.id, actor: { kind: "user", id: opts.ownerId }, changes: { note: [null, `paid by ${tag}`] } }));
  return { tag, contact, conv, deal, dealOpen, o1, o2, o3, q1, q2, p1, p2, b1, b2, b3, ps1, ps2, fb, t1, t2, asset, key, ap };
}

/** Every table of the `public` schema as lower-cased JSON text: for «this word is nowhere». */
export async function dumpAll(): Promise<Record<string, string>> {
  const tables = (await db().execute(sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)) as unknown as { table_name: string }[];
  const out: Record<string, string> = {};
  for (const { table_name } of tables) {
    const rows = (await db().execute(sql.raw(`select row_to_json(t)::text as j from "${table_name}" t`))) as unknown as { j: string }[];
    out[table_name] = rows.map((r) => r.j).join("\n").toLowerCase();
  }
  return out;
}
export const whereFound = (dump: Record<string, string>, word: string) => Object.entries(dump).filter(([, text]) => text.includes(word.toLowerCase())).map(([t]) => t);

export const money = async (contactId: string) => {
  const S = schema, q = db();
  const rows = {
    payments: await q.select({ id: S.payments.id, amount: S.payments.amount, paidAt: S.payments.paidAt, kind: S.payments.kind, method: S.payments.method, orderId: S.payments.orderId, voidedAt: S.payments.voidedAt }).from(S.payments).where(sql`${S.payments.contactId} = ${contactId}`).orderBy(S.payments.id),
    orders: await q.select({ id: S.orders.id, number: S.orders.number, total: S.orders.total, prepaid: S.orders.prepaid, paid: S.orders.paid, createdAt: S.orders.createdAt, completedAt: S.orders.completedAt, stage: S.orders.stage }).from(S.orders).where(sql`${S.orders.contactId} = ${contactId}`).orderBy(S.orders.number),
    bookings: await q.select({ id: S.bookings.id, amount: S.bookings.amount, startsAt: S.bookings.startsAt, status: S.bookings.status }).from(S.bookings).where(sql`${S.bookings.contactId} = ${contactId}`).orderBy(S.bookings.id),
  };
  return JSON.parse(JSON.stringify(rows));
};
