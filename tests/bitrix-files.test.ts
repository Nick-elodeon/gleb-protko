/**
 * Перенос из Bitrix24, вторая часть: файлы сделок, клиентов и дел — во «Файлы» карточки (один раз, без событий), маршрут файла только
 * владельцу; переписка открытых линий — в диалоги клиента (канал по источнику, повтор сообщений не задваивается, отметка в истории остаётся,
 * персональный код скрыт и зашифрован, никаких событий и уведомлений).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import * as F from "./fixtures/bitrix/portal";
import * as X from "./fixtures/bitrix/files";

useTestEnv();
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue, boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));

import { parseBitrixFileMessage, BITRIX_KINDS } from "@/lib/import/bitrix/protocol";
import { olChannelOf, maskSensitive } from "@/lib/import/bitrix/normalize";

let dbm: typeof import("@/lib/db");
let imp: typeof import("@/lib/import/bitrix/importer");
let route: typeof import("@/app/api/import/bitrix/file/route");
let crypto: typeof import("@/lib/crypto");
const S = () => dbm.schema;
const db = () => dbm.db();
const count = async (table: string, where = "true") => Number(((await db().execute(sql.raw(`select count(*)::int as n from ${table} where ${where}`))) as unknown as { n: number }[])[0].n);
const dealByExt = async (ext: string) => (await db().select().from(S().deals).where(eq(S().deals.externalId, ext)))[0];
const contactOf = async (bx: string) => (await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "contact"), eq(S().externalRefs.externalId, bx))))[0].localId!;

let ownerId = "";
const OWNER = () => ({ userId: ownerId, role: "owner", name: "Глеб", businesses: ["polar", "homestory"] });
const MANAGER = () => ({ userId: ownerId, role: "manager", name: "m", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true } });

function upload(meta: Record<string, string>, body: Buffer | Blob, name = meta.name ?? "f.bin") {
  const form = new FormData();
  form.set("file", body instanceof Blob ? body : new Blob([new Uint8Array(body)], { type: meta.mime }), name);
  for (const [k, v] of Object.entries(meta)) form.set(k, v);
  return route.POST(new Request("https://polar.example.com/api/import/bitrix/file", { method: "POST", body: form }));
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  imp = await import("@/lib/import/bitrix/importer");
  crypto = await import("@/lib/crypto");
  route = await import("@/app/api/import/bitrix/file/route");
  await resetDb();
  const [o] = await db().insert(S().users).values({ email: "owner@homestory.test", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  for (const [kind, items] of F.ORDER) {
    const r = await imp.importBitrixBatch(kind as (typeof BITRIX_KINDS)[number], structuredClone(items) as Record<string, unknown>[]);
    expect(r.failed, kind).toBe(0);
  }
});
afterAll(async () => { await dbm.closeDb(); });

describe("протокол и преобразования", () => {
  it("сообщение с файлом: только наша форма и Blob; проверка списка — только ID файлов", () => {
    const blob = new Blob([new Uint8Array(X.PDF)], { type: "application/pdf" });
    expect(parseBitrixFileMessage({ type: "gp-bitrix-file", seq: 1, ...X.activityFile, blob })).toMatchObject({ ownerKind: "activity", ownerExternalId: "7003", fileId: "disk:9001", name: "raschet.pdf" });
    expect(parseBitrixFileMessage({ type: "gp-bitrix-file-check", seq: 2, ids: ["501", "disk:9001"] })).toEqual({ type: "gp-bitrix-file-check", seq: 2, ids: ["501", "disk:9001"] });
    for (const bad of [null, { type: "gp-bitrix-file", seq: 1, ...X.dealFile }, { type: "gp-bitrix-file", seq: 1, ...X.dealFile, ownerKind: "order", blob },
      { type: "gp-bitrix-file", seq: 1, ...X.dealFile, fileId: "../etc", blob }, { type: "gp-bitrix-file", seq: -1, ...X.dealFile, blob },
      { type: "gp-bitrix-file-check", seq: 1, ids: ["1; drop"] }, { type: "gp-bitrix-file-check", seq: 1, ids: "501" }]) {
      expect(parseBitrixFileMessage(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("канал по коннектору; персональный код и IBAN в тексте скрываются", () => {
    expect(["whatsappbyedna", "wazzup_whatsapp", "telegrambot", "instagram", "fbinstagramdirect", "livechat", "viber", ""].map(olChannelOf))
      .toEqual(["whatsapp", "whatsapp", "telegram", "instagram", "instagram", "web", "web", "web"]);
    expect(maskSensitive(`код ${F.PCODE}, счёт ${F.IBAN}`, "[скрыто]")).toEqual({ text: "код [скрыто], счёт [скрыто]", hit: true });
    expect(maskSensitive("звоните +37120000001", "[скрыто]")).toEqual({ text: "звоните +37120000001", hit: false });
  });
});

describe("POST /api/import/bitrix/file", () => {
  it("только владелец: без входа 401, менеджер 403, файл не сохраняется", async () => {
    box.s = null;
    expect((await upload(X.dealFile, X.PNG)).status).toBe(401);
    box.s = MANAGER();
    expect((await upload(X.dealFile, X.PNG)).status).toBe(403);
    expect((await route.GET(new Request("https://polar.example.com/api/import/bitrix/file?ids=501"))).status).toBe(403);
    expect(await count("attachments")).toBe(0);
    expect(await count("assets")).toBe(0);
  });

  it("файл сделки — во «Файлы» сделки (с превью), повтор не задваивает", async () => {
    box.s = OWNER();
    const d101 = await dealByExt("deal:101");
    const r = await upload(X.dealFile, X.PNG);
    expect(r.status, await r.clone().text()).toBe(201);
    expect(await r.json()).toMatchObject({ ok: true, duplicate: false, entity: { type: "deal", id: d101.id } });
    const [att] = await db().select().from(S().attachments).where(eq(S().attachments.entityId, d101.id));
    expect(att).toMatchObject({ entityType: "deal", label: "Фото замеров", createdBy: ownerId, deletedAt: null });
    const [asset] = await db().select().from(S().assets).where(eq(S().assets.id, att.assetId));
    expect(asset).toMatchObject({ kind: "image", mime: "image/png", visibility: "private", source: "bitrix", originalName: "zamer-gostinaya.png", bytes: X.PNG.length });
    expect(asset.storageKey).toMatch(/^att\//);
    expect(asset.thumbKey).toMatch(/^att\//);
    // как обычное вложение: видно в списке «Файлы» карточки
    const { listAttachments } = await import("@/lib/activity/files");
    const list = await listAttachments(OWNER() as never, { type: "deal", id: d101.id });
    expect(list.items.map((i) => i.name)).toEqual(["zamer-gostinaya.png"]);

    const again = await upload(X.dealFile, X.PNG);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true, attachmentId: att.id });
    // тот же файл под другим ID в той же сделке — тоже не второй раз
    const copy = await upload({ ...X.dealFile, fileId: "502" }, X.PNG);
    expect(await copy.json()).toMatchObject({ duplicate: true, attachmentId: att.id });
    expect(await count("attachments", `entity_id = '${d101.id}'`)).toBe(1);
    expect(await count("assets")).toBe(1);
    const have = await (await route.GET(new Request("https://polar.example.com/api/import/bitrix/file?ids=501,502,503"))).json();
    expect(have.have.sort()).toEqual(["501", "502"]);
  });

  it("вложение дела — в сделку дела; файл клиента — клиенту", async () => {
    box.s = OWNER();
    const d101 = await dealByExt("deal:101");
    const a = await upload(X.activityFile, X.PDF);
    expect(a.status).toBe(201);
    expect((await a.json()).entity).toEqual({ type: "deal", id: d101.id });
    const c = await upload(X.contactFile, X.PDF);
    expect(c.status).toBe(201);
    expect((await c.json()).entity).toEqual({ type: "contact", id: await contactOf("12") });
    expect(await count("attachments")).toBe(3);
  });

  it("нет сделки — 409 no_owner; запрещённый формат — 422; больше 50 МБ — 413; без файла — 400", async () => {
    box.s = OWNER();
    const no = await upload({ ...X.dealFile, ownerExternalId: "424242", fileId: "700" }, X.PNG);
    expect(no.status).toBe(409);
    expect(await no.json()).toMatchObject({ code: "no_owner" });
    expect((await upload({ ...X.dealFile, fileId: "701", name: "x.svg", mime: "image/svg+xml" }, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).status).toBe(422);
    expect((await upload({ ...X.dealFile, fileId: "702", name: "big.pdf" }, new Blob([new Uint8Array(X.PDF), new Uint8Array(50 * 1024 * 1024)]))).status).toBe(413);
    const form = new FormData();
    form.set("ownerKind", "deal");
    expect((await route.POST(new Request("https://polar.example.com/api/import/bitrix/file", { method: "POST", body: form }))).status).toBe(400);
    expect((await upload({ ...X.dealFile, fileId: "bad id" }, X.PNG)).status).toBe(400);
    expect(await count("attachments")).toBe(3);
  });

  it("на файлы ничего не срабатывает: нет событий, уведомлений, заданий; аудит есть", async () => {
    for (const t of ["domain_events", "notifications", "automation_runs", "subscriptions"]) expect(await count(t), t).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
    expect(await count("audit_log", "entity_type = 'attachment' and action = 'create'")).toBe(3);
  });
});

describe("переписка открытых линий", () => {
  it("сессия Instagram — диалог клиента в «Переписке»: каналы, направления, порядок, закрыт и прочитан", async () => {
    const r = await imp.importBitrixBatch("olChats", [structuredClone(X.igChat), structuredClone(X.waChat)] as never);
    expect(r, JSON.stringify(r.errors)).toMatchObject({ saved: 2, failed: 0 });
    const ilze = await contactOf("12");
    expect(await contactOf("13")).toBe(ilze);
    const convs = await db().select().from(S().conversations).where(eq(S().conversations.contactId, ilze)).orderBy(S().conversations.lastMessageAt);
    const ig = convs.find((c) => c.channel === "instagram")!, wa = convs.find((c) => c.channel === "whatsapp")!;
    expect(ig).toMatchObject({ business: "homestory", externalId: "bitrix:ol:3301", status: "closed", unread: 0 });
    expect(wa).toMatchObject({ business: "homestory", externalId: "bitrix:ol:3302", status: "closed", unread: 0 });
    expect(ig.lastMessageAt.toISOString()).toBe(new Date("2025-01-10T09:47:00+02:00").toISOString());
    expect(ig.createdAt.toISOString()).toBe(new Date("2025-01-10T09:29:00+02:00").toISOString());
    const msgs = await db().select().from(S().messages).where(eq(S().messages.conversationId, ig.id)).orderBy(S().messages.createdAt);
    expect(msgs.map((m) => m.direction)).toEqual(["note", "in", "out", "out", "in", "in"]);
    expect(msgs[1].text).toBe("Здравствуйте! Сколько стоит химчистка 6 полотен?");
    const [anna] = await db().select().from(S().users).where(eq(S().users.email, "anna@homestory.test"));
    expect(msgs[3]).toMatchObject({ authorId: anna.id, delivery: "sent", externalId: "bitrix:ol:80004" });
    expect(msgs[2].authorId).toBeNull();
    expect(msgs[4].attachments).toEqual([{ url: "https://homestory.bitrix24.ru/disk/downloadFile/77/?ncc=1", mime: "image/jpeg", name: "shtory.jpg" }]);
    expect(msgs[4].text).toBe("shtory.jpg");
    // отметка в истории сделки от переноса дел осталась одна
    const d102 = await dealByExt("deal:102");
    expect(await count("activities", `ref = 'deal:${d102.id}' and kind = 'chat'`)).toBe(1);
  });

  it("персональный код в чате скрыт, значение — только шифротекстом", async () => {
    const [m] = await db().select().from(S().messages).where(eq(S().messages.externalId, "bitrix:ol:80006"));
    expect(m.text).toBe("Договор на меня, код [скрыто]");
    const [v] = await db().select().from(S().sensitiveValues).where(and(eq(S().sensitiveValues.entityType, "message"), eq(S().sensitiveValues.entityId, m.id)));
    expect(crypto.decrypt(v.cipher)).toBe(`Договор на меня, код ${F.PCODE}`);
    for (const [table, col] of [["messages", "text"], ["conversations", "last_preview"], ["source_archive", "data::text"]]) {
      expect(await count(table, `${col} like '%${F.PCODE}%'`), table).toBe(0);
    }
  });

  it("повтор и продолжение сессии: сообщения по ID один раз, новое добавляется, строка диалога — по последнему", async () => {
    const before = await count("messages");
    const again = await imp.importBitrixBatch("olChats", [structuredClone(X.igChat), structuredClone(X.waChat)] as never);
    expect(again).toMatchObject({ saved: 0, skipped: 2, failed: 0 });
    expect(await count("messages")).toBe(before);
    const more = await imp.importBitrixBatch("olChats", [structuredClone(X.igChatMore)] as never);
    expect(more).toMatchObject({ saved: 1, failed: 0 });
    expect(await count("messages")).toBe(before + 1);
    expect(await count("conversations", "external_id like 'bitrix:ol:%'")).toBe(2);
    const [ig] = await db().select().from(S().conversations).where(eq(S().conversations.externalId, "bitrix:ol:3301"));
    expect(ig.lastPreview).toBe("Записала на пятницу, 10:00.");
    expect(await count("sensitive_values", "entity_type = 'message'")).toBe(1);
  });

  it("чат без клиента в панели — no_contact; форма проверяется", async () => {
    const r = await imp.importBitrixBatch("olChats", [structuredClone(X.orphanChat)] as never);
    expect(r).toMatchObject({ saved: 0, failed: 1, errors: [{ id: "3303", code: "no_contact" }] });
    const { BitrixBody } = await import("@/lib/import/bitrix/schemas");
    expect(BitrixBody.safeParse({ kind: "olChats", items: [X.igChat] }).success).toBe(true);
    expect(BitrixBody.safeParse({ kind: "olChats", items: [{ ...X.igChat, messages: [{ id: 1, authorType: "robot", text: "x", date: "2025-01-01" }] }] }).success).toBe(false);
    expect(BitrixBody.safeParse({ kind: "olChats", items: [{ messages: [] }] }).success).toBe(false);
  });

  it("на переписку ничего не срабатывает: нет событий, уведомлений, сообщений в очереди, «последняя активность» клиента не трогается", async () => {
    for (const t of ["domain_events", "notifications", "automation_runs", "approvals", "ai_runs"]) expect(await count(t), t).toBe(0);
    expect(await count("messages", "delivery <> 'sent'")).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
    // лента клиента: строк о новых сообщениях не добавилось (только отметки переноса дел)
    expect(await count("activities", "kind = 'message'")).toBe(0);
  });
});
