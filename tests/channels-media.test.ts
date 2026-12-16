/**
 * Каналы и медиа (переезд из Битрикса, 16.12): аккаунты каналов, WhatsApp через Meta и 360dialog (один и тот же формат), файлы клиентов
 * (фото, голосовые с расшифровкой, PDF) во всех каналах, «с телефона» (coexistence: эхо, история, контакты), шаблоны при закрытом окне,
 * Messenger (вход и ответ, HUMAN_AGENT), «Тест» без отправки клиентам. Все провайдеры — подделка fetch: ни одного настоящего запроса.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.WHATSAPP_TOKEN = "WA-ENV-TOKEN-1234567890";
process.env.WHATSAPP_PHONE_ID_HOMESTORY = "1110001";
delete process.env.WHATSAPP_PHONE_ID_POLAR;
process.env.META_APP_SECRET = "appsecret";
process.env.META_PAGE_ID_HOMESTORY = "PAGE_HS";
process.env.META_PAGE_ID_POLAR = "PAGE_POLAR";
process.env.WEBHOOK_KEY = "hook-key-123456";
process.env.TG_CLIENT_BOT_POLAR = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij";
process.env.POSTMARK_TOKEN = "pm-token";
process.env.EMAIL_FROM_HOMESTORY = "info@homestory.lv";
process.env.EMAIL_FROM_POLAR = "hello@polar.lv";

vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const transcribe = vi.fn(async () => "Тюль светлый, почти белый, до пола.");
vi.mock("@/lib/stt", () => ({ transcribe: (...a: unknown[]) => transcribe(...(a as [])) }));

// ------------------------------------------------------------------ fake providers

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpeg-bytes-of-a-window")]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png")]);
const OGG = Buffer.concat([Buffer.from("OggS"), Buffer.from("voice-of-ilze")]);
const PDF = Buffer.from("%PDF-1.4 fabrics 2026");

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
const calls: Call[] = [];
let templates: { name: string; language: string; status: string; category: string; components: { type: string; text?: string }[] }[] = [];
let failMessages = false;
let n = 0;

function headersOf(init?: RequestInit): Record<string, string> {
  const h = new Headers(init?.headers);
  const o: Record<string, string> = {};
  h.forEach((v, k) => { o[k] = v; });
  return o;
}
const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
const bin = (b: Buffer, type: string) => new Response(new Uint8Array(b), { status: 200, headers: { "content-type": type, "content-length": String(b.length) } });

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? "GET";
  let body: unknown = null;
  if (init?.body instanceof FormData) { body = Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === "string" ? v : `file:${(v as File).name}:${(v as File).type}`])); }
  else if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
  calls.push({ url, method, headers: headersOf(init), body });
  const u = new URL(url);
  // media files
  if (u.hostname === "lookaside.fbsbx.com") return u.searchParams.get("mid") === "voice" ? bin(OGG, "audio/ogg") : bin(JPEG, "image/jpeg");
  if (u.hostname === "waba-v2.360dialog.io" && u.pathname === "/whatsapp_business/attachments/") return bin(OGG, "audio/ogg");
  if (u.hostname.endsWith("fbcdn.net")) return bin(PNG, "image/png");
  if (u.hostname === "api.telegram.org" && u.pathname.includes("/getFile")) return ok({ ok: true, result: { file_path: "photos/file_1.jpg" } });
  if (u.hostname === "api.telegram.org" && u.pathname.startsWith("/file/")) return bin(JPEG, "image/jpeg");
  if (u.hostname === "evil.example.com") return bin(JPEG, "image/jpeg");
  // WhatsApp media info
  if (/\/MEDIA_IMG$/.test(u.pathname)) return ok({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=img", mime_type: "image/jpeg", file_size: JPEG.length });
  if (/\/MEDIA_VOICE$/.test(u.pathname)) return ok({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=voice", mime_type: "audio/ogg; codecs=opus", file_size: 50 });
  if (u.hostname === "waba-v2.360dialog.io" && u.pathname === "/MEDIA_360") return ok({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=360", mime_type: "audio/ogg" });
  // 360dialog config
  if (u.hostname === "waba-v2.360dialog.io" && u.pathname === "/v1/configs/webhook") return ok({ url: "https://polar.example.com/api/webhooks/wa360?key=hook-key-123456" });
  if (u.hostname === "waba-v2.360dialog.io" && u.pathname === "/v1/configs/templates") return ok({ waba_templates: templates });
  // sends
  if (method === "POST" && (u.pathname.endsWith("/messages"))) {
    if (failMessages) return new Response(JSON.stringify({ error: { message: "Re-engagement message", code: 131047 } }), { status: 400 });
    n++;
    return u.hostname === "graph.facebook.com" && u.pathname.endsWith("/me/messages") ? ok({ recipient_id: "x", message_id: `m_${n}` }) : ok({ messages: [{ id: `wamid.${n}` }] });
  }
  if (method === "POST" && u.pathname.endsWith("/media")) return ok({ id: `up.${++n}` });
  // Meta reads
  if (u.pathname.endsWith("/message_templates")) return ok({ data: templates });
  if (u.pathname.endsWith("/subscribed_apps")) return method === "POST" ? ok({ success: true }) : ok({ data: [{ subscribed_fields: ["messages", "leadgen"] }] });
  if (u.searchParams.get("fields")?.includes("display_phone_number")) return ok({ display_phone_number: "+371 2000 0012", verified_name: "HomeStory Riga", quality_rating: "GREEN" });
  if (u.searchParams.get("fields") === "first_name,last_name") return ok({ first_name: "Ilze", last_name: "B." });
  return new Response(JSON.stringify({ error: { message: `unexpected ${method} ${url}` } }), { status: 404 });
}

let dbm: typeof import("@/lib/db");
let hooks: typeof import("@/lib/crm/webhooks");
let svc: typeof import("@/lib/crm/service");
let acc: typeof import("@/lib/channels/accounts");
let media: typeof import("@/lib/channels/media");
let out: typeof import("@/lib/channels/outbound");
let admin: typeof import("@/lib/channels/admin");
const D = () => dbm.db();
const S = () => dbm.schema;
const owner = { kind: "user" as const, id: "00000000-0000-4000-8000-0000000000aa" };
const ts = () => String(Math.floor(Date.now() / 1000));
const waHook = (phoneId: string, field: string, value: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneId, display_phone_number: "37120000012" }, ...value } }] }] });
const until = async (fn: () => Promise<boolean>, ms = 3000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 25)); } };
async function convOf(channel: string, externalId: string) {
  const [c] = await D().select().from(S().conversations).where(and(eq(S().conversations.channel, channel as never), eq(S().conversations.externalId, externalId)));
  return c;
}
const msgsOf = (conversationId: string) => D().select().from(S().messages).where(eq(S().messages.conversationId, conversationId)).orderBy(S().messages.createdAt);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  (await import("@/lib/channels/http")).setChannelsFetch(fakeFetch as typeof fetch);
  hooks = await import("@/lib/crm/webhooks");
  svc = await import("@/lib/crm/service");
  acc = await import("@/lib/channels/accounts");
  media = await import("@/lib/channels/media");
  out = await import("@/lib/channels/outbound");
  admin = await import("@/lib/channels/admin");
  await D().insert(S().users).values({ id: owner.id, email: "owner@t.lv", name: "Глеб", role: "owner", passwordHash: "x" } as never).onConflictDoNothing();
});
afterAll(async () => { (await import("@/lib/channels/http")).setChannelsFetch(null); await dbm.closeDb(); });

describe("аккаунты каналов", () => {
  it("env — запасной путь; строка таблицы побеждает; адаптер для распределения", async () => {
    expect(await acc.businessForAccount("whatsapp", "1110001")).toBe("homestory");
    expect(await acc.businessForAccount("whatsapp", "999")).toBeNull();
    expect(await acc.businessForAccount("lead_ads", "PAGE_POLAR")).toBe("polar");
    expect(await acc.syncAccountsFromEnv()).toBeGreaterThan(0);
    expect(await acc.syncAccountsFromEnv()).toBe(0); // second run adds nothing
    const [row] = await D().select().from(S().channelAccounts).where(and(eq(S().channelAccounts.channel, "whatsapp"), eq(S().channelAccounts.externalId, "1110001")));
    expect(row).toMatchObject({ business: "homestory", source: "env", status: "connected", credentialId: null });
    expect((await acc.accountFor("homestory", "whatsapp"))?.externalId).toBe("1110001");
  });
});

describe("WhatsApp: входящие файлы (Meta Cloud API)", () => {
  it("фото и голосовое: скачаны по media id с токеном, лежат приватно в диалоге, голосовое расшифровано", async () => {
    calls.length = 0;
    await hooks.handleMeta(waHook("1110001", "messages", {
      contacts: [{ wa_id: "37120000001", profile: { name: "Илзе Берзиня" } }],
      messages: [
        { from: "37120000001", id: "img1", timestamp: ts(), type: "image", image: { id: "MEDIA_IMG", mime_type: "image/jpeg", caption: "Спальня: 2,40 × 1,60" } },
        { from: "37120000001", id: "voice1", timestamp: ts(), type: "audio", audio: { id: "MEDIA_VOICE", mime_type: "audio/ogg; codecs=opus", voice: true } },
      ],
    }));
    const conv = await convOf("whatsapp", "37120000001");
    expect(conv.business).toBe("homestory");
    const [img, voice] = await msgsOf(conv.id);
    expect(img.text).toBe("Спальня: 2,40 × 1,60");
    expect(img.attachments[0]).toMatchObject({ kind: "image", mime: "image/jpeg" });
    expect(img.attachments[0].url).toMatch(/^\/api\/attachments\/[0-9a-f-]{36}$/);
    const info = calls.find((c) => c.url.endsWith("/MEDIA_IMG"))!;
    expect(info.headers.authorization).toBe("Bearer WA-ENV-TOKEN-1234567890");
    expect(calls.find((c) => c.url.startsWith("https://lookaside.fbsbx.com"))!.headers.authorization).toBe("Bearer WA-ENV-TOKEN-1234567890");
    const [asset] = await D().select().from(S().assets).where(eq(S().assets.id, img.attachments[0].assetId!));
    expect(asset).toMatchObject({ visibility: "private", mime: "image/jpeg" });
    expect(asset.storageKey).toMatch(/^att\//);
    const [link] = await D().select().from(S().attachments).where(eq(S().attachments.id, img.attachments[0].attachmentId!));
    expect(link).toMatchObject({ entityType: "conversation", entityId: conv.id });
    expect(voice.attachments[0]).toMatchObject({ kind: "voice", mime: "audio/ogg" });
    await until(async () => Boolean((await D().select().from(S().assets).where(eq(S().assets.id, voice.attachments[0].assetId!)))[0]?.transcript));
    const views = await media.mediaViews([voice]);
    expect(views[voice.id][0]).toMatchObject({ kind: "voice", transcript: "Тюль светлый, почти белый, до пола." });
    const [after] = await D().select().from(S().conversations).where(eq(S().conversations.id, conv.id));
    expect(after.lastPreview).toBe("Голосовое");
  });

  it("тот же файл в том же диалоге хранится один раз; чужой хост и SVG не принимаются", async () => {
    const conv = await convOf("whatsapp", "37120000001");
    const a = await media.storeDialogFile({ buf: JPEG, name: "a.jpg", conversationId: conv.id, business: "homestory", actor: owner });
    expect(a.duplicate).toBe(true);
    expect(media.detectMedia(Buffer.from("<svg onload=alert(1)>"), "x.svg").ok).toBe(false);
    expect(media.detectMedia(Buffer.from("<html><script>"), "x.txt").ok).toBe(false);
    expect(media.detectMedia(Buffer.from("MZ\x90\x00binary"), "setup.exe").ok).toBe(false);
    await expect(media.downloadUrl("https://evil.example.com/a.jpg")).rejects.toThrow(/чужой адрес/);
    await expect(media.downloadUrl("http://scontent.xx.fbcdn.net/a.jpg")).rejects.toThrow(/https/);
  });

  it("файл, который не скачался, остаётся строкой с причиной; сообщение не теряется", async () => {
    await hooks.handleMeta(waHook("1110001", "messages", { messages: [{ from: "37120000001", id: "doc-broken", timestamp: ts(), type: "document", document: { id: "MISSING", mime_type: "application/pdf", filename: "Смета.pdf" } }] }));
    const conv = await convOf("whatsapp", "37120000001");
    const m = (await msgsOf(conv.id)).find((x) => x.externalId === "wa:doc-broken")!;
    expect(m.attachments[0]).toMatchObject({ kind: "document", name: "Смета.pdf", failed: "не удалось скачать" });
  });
});

describe("WhatsApp «телефон + панель» (coexistence)", () => {
  it("эхо с телефона — исходящее «с телефона», снимает «ждёт ответа»; повтор не дублирует", async () => {
    const conv = await convOf("whatsapp", "37120000001");
    expect(conv.slaDueAt).not.toBeNull();
    const echo = waHook("1110001", "smb_message_echoes", { message_echoes: [{ from: "37120000012", to: "37120000001", id: "echo1", timestamp: ts(), type: "text", text: { body: "Илзе, фото получили! Пришлю ткани в течение часа." } }] });
    await hooks.handleMeta(echo);
    await hooks.handleMeta(echo);
    const rows = (await msgsOf(conv.id)).filter((m) => m.externalId === "wa:echo1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ direction: "out", fromPhone: true, delivery: "sent" });
    const [after] = await D().select().from(S().conversations).where(eq(S().conversations.id, conv.id));
    expect(after.slaDueAt).toBeNull();
    expect(after.unread).toBe(0);
    expect(after.lastPreview).toMatch(/^Вы \(с телефона\): Илзе/);
  });

  it("история — тихий импорт: ни «ждёт ответа», ни событий для ИИ; файлы истории не качаются", async () => {
    const before = (await D().execute(sql`select count(*)::int as n from domain_events where name = 'conversation.message_received'`)) as unknown as { n: number }[];
    const old = String(Math.floor(Date.now() / 1000) - 30 * 86400);
    await hooks.handleMeta(waHook("1110001", "history", { history: [{ metadata: { phase: 0 }, threads: [{ id: "37129999999", messages: [
      { from: "37129999999", id: "h1", timestamp: old, type: "text", text: { body: "Добрый день, нужны рулонные шторы" } },
      { from: "37120000012", id: "h2", timestamp: old, type: "text", text: { body: "Здравствуйте! Пришлите размеры" } },
      { from: "37129999999", id: "h3", timestamp: old, type: "image", image: { id: "MEDIA_IMG", mime_type: "image/jpeg" } },
    ] }] }] }));
    const conv = await convOf("whatsapp", "37129999999");
    expect(conv.unread).toBe(0);
    expect(conv.slaDueAt).toBeNull();
    const ms = await msgsOf(conv.id);
    expect(ms.map((m) => [m.direction, m.fromPhone])).toEqual([["in", false], ["out", true], ["in", false]]);
    expect(ms[2].attachments[0]).toMatchObject({ kind: "image", failed: expect.stringMatching(/истории/) });
    const after = (await D().execute(sql`select count(*)::int as n from domain_events where name = 'conversation.message_received'`)) as unknown as { n: number }[];
    expect(after[0].n).toBe(before[0].n);
    const tasks = await D().select().from(S().tasks).where(sql`${S().tasks.refKey} = ${`rule:new_lead:${conv.id}`}`);
    expect(tasks).toHaveLength(0);
  });

  it("контакты телефона (smb_app_state_sync) → клиенты предприятия; «remove» ничего не удаляет", async () => {
    await hooks.handleMeta(waHook("1110001", "smb_app_state_sync", { state_sync: [
      { type: "contact", action: "add", contact: { full_name: "Янис Берзиньш", phone_number: "37120000047" } },
      { type: "contact", action: "remove", contact: { full_name: "Кто-то", phone_number: "37120000048" } },
    ] }));
    const [c] = await D().select().from(S().contacts).where(eq(S().contacts.phone, "+37120000047"));
    expect(c).toMatchObject({ name: "Янис Берзиньш", businesses: ["homestory"] });
    expect(await D().select().from(S().contacts).where(eq(S().contacts.phone, "+37120000048"))).toHaveLength(0);
  });
});

describe("WhatsApp через 360dialog", () => {
  it("подключение ключом: ключ только зашифрован, вебхук 360dialog направлен в панель, «Тест» без сообщений", async () => {
    calls.length = 0;
    const r = await admin.connectWhatsApp({ business: "polar", provider: "360dialog", phoneId: "", display: "+371 2000 0058", key: "D360-KEY-abcdefghijklmnop", actor: owner });
    expect(r.test.ok).toBe(true);
    expect(r.account).toMatchObject({ channel: "whatsapp", business: "polar", provider: "360dialog", externalId: "pending:37120000058", status: "connected" });
    const [cred] = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.id, r.account.credentialId!));
    expect(cred.provider).toBe("whatsapp");
    expect(cred.secretCipher).not.toContain("D360-KEY");
    expect(JSON.stringify(cred.meta)).not.toContain("D360-KEY");
    const set = calls.find((c) => c.method === "POST" && c.url.endsWith("/v1/configs/webhook"))!;
    expect(set.headers["d360-api-key"]).toBe("D360-KEY-abcdefghijklmnop");
    expect(set.body).toEqual({ url: "https://polar.example.com/api/webhooks/wa360?key=hook-key-123456" });
    expect(calls.filter((c) => c.url.endsWith("/messages"))).toHaveLength(0);
  });

  it("первое сообщение называет Phone number ID; голосовое скачано через хост 360dialog с D360-API-KEY", async () => {
    calls.length = 0;
    await hooks.handleMeta({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "2220002", display_phone_number: "37120000058" }, messages: [{ from: "37126000001", id: "p1", timestamp: ts(), type: "audio", audio: { id: "MEDIA_360", mime_type: "audio/ogg", voice: true } }] } }] }] });
    const conv = await convOf("whatsapp", "37126000001");
    expect(conv.business).toBe("polar");
    expect((await acc.getAccount("whatsapp", "2220002"))?.provider).toBe("360dialog");
    const file = calls.find((c) => c.url.startsWith("https://waba-v2.360dialog.io/whatsapp_business/attachments/"))!;
    expect(file.headers["d360-api-key"]).toBe("D360-KEY-abcdefghijklmnop");
    expect(file.headers.authorization).toBeUndefined();
    const [m] = await msgsOf(conv.id);
    expect(m.attachments[0]).toMatchObject({ kind: "voice", mime: "audio/ogg" });
  });

  it("ответ уходит на waba-v2.360dialog.io/messages с тем же телом, что у Meta", async () => {
    calls.length = 0;
    const conv = await convOf("whatsapp", "37126000001");
    const r = await svc.sendMessage(conv.id, "Да, купель свободна в субботу", { authorId: owner.id });
    expect(r.message.delivery).toBe("sent");
    const send = calls.find((c) => c.method === "POST" && c.url === "https://waba-v2.360dialog.io/messages")!;
    expect(send.headers["d360-api-key"]).toBe("D360-KEY-abcdefghijklmnop");
    expect(send.body).toMatchObject({ messaging_product: "whatsapp", to: "37126000001", type: "text", text: { body: "Да, купель свободна в субботу" } });
  });

  it("вебхук /api/webhooks/wa360: без ключа — 401, с ключом — сообщение сохранено", async () => {
    const { POST } = await import("@/app/api/webhooks/[provider]/route");
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "2220002" }, messages: [{ from: "37126000002", id: "hook1", timestamp: ts(), type: "text", text: { body: "Сколько стоит аренда купели?" } }] } }] }] });
    const ctx = { params: Promise.resolve({ provider: "wa360" }) };
    expect((await POST(new Request("https://p.example/api/webhooks/wa360", { method: "POST", body }), ctx)).status).toBe(401);
    expect((await POST(new Request("https://p.example/api/webhooks/wa360?key=hook-key-123456", { method: "POST", body }), ctx)).status).toBe(200);
    expect((await convOf("whatsapp", "37126000002"))?.business).toBe("polar");
  });
});

describe("файлы из композера", () => {
  it("WhatsApp: файл загружается провайдеру, уходит по media id с подписью; хранится в диалоге", async () => {
    calls.length = 0;
    const conv = await convOf("whatsapp", "37120000001");
    await D().update(S().conversations).set({ windowEndsAt: new Date(Date.now() + 3600_000) }).where(eq(S().conversations.id, conv.id));
    const r = await out.sendFiles(conv.id, [{ buf: PDF, name: "Ткани HomeStory — римские 2026.pdf" }], "Ткани для спальни", { authorId: owner.id });
    expect(r.message.delivery).toBe("sent");
    expect(r.message.attachments[0]).toMatchObject({ kind: "document", mime: "application/pdf", name: "Ткани HomeStory — римские 2026.pdf" });
    const up = calls.find((c) => c.url.endsWith("/1110001/media"))!;
    expect(up.body).toMatchObject({ messaging_product: "whatsapp", type: "application/pdf" });
    const send = calls.find((c) => c.url.endsWith("/1110001/messages"))!;
    expect(send.body).toMatchObject({ to: "37120000001", type: "document", document: { id: expect.stringMatching(/^up\./), caption: "Ткани для спальни", filename: "Ткани HomeStory — римские 2026.pdf" } });
  });

  it("окно 24 ч закрыто: файл сохранён, но не отправлен (нужен шаблон); SVG отклоняется до отправки", async () => {
    const conv = await convOf("whatsapp", "37120000001");
    await D().update(S().conversations).set({ windowEndsAt: new Date(Date.now() - 1000) }).where(eq(S().conversations.id, conv.id));
    const r = await out.sendFiles(conv.id, [{ buf: PNG, name: "plan.png" }], "", { authorId: owner.id });
    expect(r.message.delivery).toBe("failed");
    expect(r.message.error).toMatch(/Окно 24 часа/);
    await expect(out.sendFiles(conv.id, [{ buf: Buffer.from("<svg/>"), name: "x.svg" }], "", { authorId: owner.id })).rejects.toThrow(/x\.svg/);
  });
});

describe("шаблоны WhatsApp", () => {
  it("список одобренных из API провайдера, заполнение переменных, отправка шаблона", async () => {
    templates = [
      { name: "zamer_reminder", language: "ru", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "Здравствуйте, {{1}}! Напоминаем о замере {{2}}." }] },
      { name: "draft_one", language: "ru", status: "PENDING", category: "MARKETING", components: [{ type: "BODY", text: "x" }] },
    ];
    // a Meta number (needs the WABA id for templates)
    await admin.connectWhatsApp({ business: "homestory", provider: "meta", phoneId: "1110001", wabaId: "5550001", key: "EAAG-meta-system-user-token-123", display: "+371 2000 0012", actor: owner });
    const list = await out.approvedTemplates("homestory", { refresh: true });
    expect(list.templates.map((t) => t.name)).toEqual(["zamer_reminder"]);
    expect(list.templates[0]).toMatchObject({ vars: 2 });
    expect(calls.some((c) => c.url.includes("/5550001/message_templates"))).toBe(true);
    const conv = await convOf("whatsapp", "37120000001");
    await expect(out.sendTemplate(conv.id, { templateId: list.templates[0].id, params: ["Илзе"] }, { authorId: owner.id })).rejects.toThrow(/Заполните все поля/);
    calls.length = 0;
    const r = await out.sendTemplate(conv.id, { templateId: list.templates[0].id, params: ["Илзе", "в четверг в 17:00"] }, { authorId: owner.id });
    expect(r.message).toMatchObject({ delivery: "sent", text: "Здравствуйте, Илзе! Напоминаем о замере в четверг в 17:00." });
    const send = calls.find((c) => c.url.endsWith("/1110001/messages"))!;
    expect(send.headers.authorization).toBe("Bearer EAAG-meta-system-user-token-123");
    expect(send.body).toMatchObject({ type: "template", template: { name: "zamer_reminder", language: { code: "ru" }, components: [{ type: "body", parameters: [{ type: "text", text: "Илзе" }, { type: "text", text: "в четверг в 17:00" }] }] } });
    // a second sync keeps the ids (a template being filled keeps working)
    await out.syncTemplates(list.accountId!);
    expect((await out.approvedTemplates("homestory")).templates[0].id).toBe(list.templates[0].id);
  });

  it("sendWhatsAppTemplate (mig-all): approved template to any number; the team invite uses `team_invite` when Meta approved it", async () => {
    const { sendWhatsAppTemplate } = await import("@/lib/crm/channels");
    await expect(sendWhatsAppTemplate("homestory", "+371 2000 0099", "team_invite", ["Анна", "https://x", "72"])).rejects.toThrow(/не одобрен/);
    await expect(sendWhatsAppTemplate("homestory", "12", "zamer_reminder", ["a", "b"])).rejects.toThrow(/Неверный номер/);
    await expect(sendWhatsAppTemplate("homestory", "+371 2000 0099", "zamer_reminder", ["Анна"])).rejects.toThrow(/заполните все поля/);
    calls.length = 0;
    expect(await sendWhatsAppTemplate("homestory", "+371 2000 0099", "zamer_reminder", ["Анна", "завтра"])).toMatch(/^wamid\./);
    expect(calls.find((c) => c.url.endsWith("/1110001/messages"))!.body).toMatchObject({ to: "37120000099", type: "template", template: { name: "zamer_reminder" } });
    templates.push({ name: "team_invite", language: "ru", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "{{1}}, вас пригласили: {{2}} ({{3}} ч)" }] });
    await out.approvedTemplates("homestory", { refresh: true });
    const { deliverInvite } = await import("@/lib/team/invite-send");
    calls.length = 0;
    const o = await deliverInvite({ channel: "whatsapp", contact: "+371 2000 0098", nameHint: "", businesses: ["homestory"], locale: "ru" } as never, "https://panel/invite/abc");
    expect(o).toEqual({ status: "sent", channel: "whatsapp" });
    const sent = calls.find((c) => c.url.endsWith("/1110001/messages"))!.body as { template: { name: string; components: { parameters: { text: string }[] }[] } };
    expect(sent.template.name).toBe("team_invite");
    expect(sent.template.components[0].parameters.map((x) => x.text)).toEqual(["коллега", "https://panel/invite/abc", "72"]);
  });
});

describe("Facebook Messenger", () => {
  it("страница выбрана после входа через Meta: подписка на сообщения, вход с фото, один клиент на человека", async () => {
    const { saveConnection } = await import("@/lib/content/publish/connections");
    const c = await saveConnection({ business: "homestory", channel: "facebook", externalId: "PAGE_HS", username: "HomeStory Riga", token: "EAAPageToken-abcdefghijklmnop", expiresAt: null, scopes: ["pages_show_list", "pages_messaging", "pages_manage_metadata"], connectedBy: null });
    const cands = await admin.metaCandidates();
    expect(cands.find((x) => x.connectionId === c.id)).toMatchObject({ channel: "messenger", canMessage: true, usedBy: null });
    calls.length = 0;
    const r = await admin.useMetaAccount({ connectionId: c.id, channel: "messenger", business: "homestory" });
    expect(r.test.ok).toBe(true);
    expect(calls.find((x) => x.method === "POST" && x.url.includes("/me/subscribed_apps"))?.url).toMatch(/subscribed_fields=messages/);
    const ev = (mid: string, text: string, attachments?: unknown[]) => ({ object: "page", entry: [{ id: "PAGE_HS", time: Date.now(), messaging: [{ sender: { id: "PSID1" }, recipient: { id: "PAGE_HS" }, timestamp: Date.now(), message: { mid, text, attachments } }] }] });
    await hooks.handleMeta(ev("mid.1", "Здравствуйте, сколько стоят римские шторы?", [{ type: "image", payload: { url: "https://scontent.xx.fbcdn.net/v/t1/abc.png" } }]));
    await hooks.handleMeta(ev("mid.2", "И карниз тоже"));
    await hooks.handleMeta(ev("mid.2", "И карниз тоже")); // redelivery
    const conv = await convOf("messenger", "PSID1");
    expect(conv.business).toBe("homestory");
    const ms = await msgsOf(conv.id);
    expect(ms).toHaveLength(2);
    expect(ms[0].attachments[0]).toMatchObject({ kind: "image", mime: "image/png" });
    const contacts = await D().select().from(S().contacts).where(eq(S().contacts.id, conv.contactId));
    expect(contacts[0].name).toBe("Ilze B.");
    expect(await D().select().from(S().contacts).where(eq(S().contacts.source, "messenger"))).toHaveLength(1);
  });

  it("mig-all: the PSID is an identity of the client (merge / duplicates see it); WhatsApp wa_id too", async () => {
    const conv = await convOf("messenger", "PSID1");
    const ids = await D().select().from(S().contactIdentities).where(eq(S().contactIdentities.contactId, conv.contactId));
    expect(ids.find((i) => i.kind === "messenger_psid")).toMatchObject({ value: "PSID1", channel: "messenger", business: "homestory" });
    const wa = await convOf("whatsapp", "37120000001");
    const waIds = await D().select().from(S().contactIdentities).where(eq(S().contactIdentities.contactId, wa.contactId));
    expect(waIds.find((i) => i.kind === "wa_id")?.value).toBe("37120000001");
  });

  it("mig-all: Messenger / Instagram to a page or account no business owns → «Не распределено» (files noted, not downloaded)", async () => {
    const { listUnrouted } = await import("@/lib/crm/unrouted");
    const { resolveBusinessForAccount } = await import("@/lib/crm/routing");
    expect(await resolveBusinessForAccount("messenger", "PAGE_HS")).toBe("homestory");
    expect(await resolveBusinessForAccount("facebook", "PAGE_HS")).toBe("homestory");
    expect(await resolveBusinessForAccount("messenger", "PAGE_X")).toBeNull();
    const before = (await listUnrouted()).length;
    calls.length = 0;
    await hooks.handleMeta({ object: "page", entry: [{ id: "PAGE_X", time: Date.now(), messaging: [{ sender: { id: "PSIDX" }, recipient: { id: "PAGE_X" }, timestamp: Date.now(), message: { mid: "mid.x1", text: "Привет", attachments: [{ type: "image", payload: { url: "https://scontent.xx.fbcdn.net/v/x.png" } }] } }] }] } as never);
    await hooks.handleMeta({ object: "instagram", entry: [{ id: "IG_X", time: Date.now(), messaging: [{ sender: { id: "IGU1" }, recipient: { id: "IG_X" }, timestamp: Date.now(), message: { mid: "ig.x1", text: "Цена?" } }] }] } as never);
    const q = await listUnrouted();
    expect(q.length - before).toBe(2);
    expect(q.find((m) => m.channel === "messenger")).toMatchObject({ accountId: "PAGE_X", threadId: "PSIDX" });
    expect(q.find((m) => m.channel === "messenger")!.text).toMatch(/Привет\n\[файлов: 1/);
    expect(q.find((m) => m.channel === "instagram")).toMatchObject({ accountId: "IG_X", text: "Цена?" });
    expect(calls.some((c) => c.url.includes("fbcdn"))).toBe(false);
    expect(await convOf("messenger", "PSIDX")).toBeUndefined();
  });

  it("mig-all: «Переезд» sees the connected channels of «Каналы»", async () => {
    const { liveChannels } = await import("@/lib/import/bitrix/migration");
    const live = await liveChannels();
    expect(live.facebook).toBe(true); // Messenger page of HomeStory is connected above
    expect(live.whatsapp).toBe(true); // HomeStory (Meta) and Polar (360dialog) numbers are connected above
    expect(live.instagram).toBe(false); // no Instagram account of either business
  });

  it("mig-all: «Сделать смету из переписки» takes the photos the panel stored (WhatsApp / Messenger files)", async () => {
    const conv = await convOf("messenger", "PSID1");
    const sharp = (await import("sharp")).default;
    const real = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#ccc" } }).jpeg().toBuffer();
    const f = await media.storeDialogFile({ buf: real, name: "okno.jpg", conversationId: conv.id, business: "homestory", actor: owner });
    await D().insert(S().messages).values({ conversationId: conv.id, direction: "in", text: "", attachments: [{ url: `/api/attachments/${f.attachmentId}`, mime: f.mime, kind: "image", attachmentId: f.attachmentId, assetId: f.assetId }] });
    const { estimateFromConversation } = await import("@/lib/crm/estimate-from-chat");
    const session = { userId: owner.id, role: "owner", name: "Глеб", job: "owner", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true }, approveLimitCents: null, features: {} } as never;
    const e = await estimateFromConversation(conv.id, session);
    expect(e.photos).toBeGreaterThanOrEqual(1);
  });

  it("ответ: в окне — RESPONSE; после 24 ч с правом — HUMAN_AGENT; после 7 дней — не уходит", async () => {
    const conv = await convOf("messenger", "PSID1");
    calls.length = 0;
    expect((await svc.sendMessage(conv.id, "Римские от 120 €", { authorId: owner.id })).message.delivery).toBe("sent");
    let send = calls.find((c) => c.url.endsWith("/me/messages"))!;
    expect(send.headers.authorization).toBe("Bearer EAAPageToken-abcdefghijklmnop");
    expect(send.body).toMatchObject({ recipient: { id: "PSID1" }, messaging_type: "RESPONSE", message: { text: "Римские от 120 €" } });
    await D().update(S().conversations).set({ windowEndsAt: new Date(Date.now() - 2 * 86400_000) }).where(eq(S().conversations.id, conv.id));
    const [a] = await D().select().from(S().channelAccounts).where(eq(S().channelAccounts.channel, "messenger"));
    const noTag = await svc.sendMessage(conv.id, "Ещё вопрос?", { authorId: owner.id });
    expect(noTag.message.delivery).toBe("failed");
    await admin.updateAccount(a.id, { humanAgent: true });
    calls.length = 0;
    expect((await svc.sendMessage(conv.id, "Подберём ткань", { authorId: owner.id })).message.delivery).toBe("sent");
    send = calls.find((c) => c.url.endsWith("/me/messages"))!;
    expect(send.body).toMatchObject({ messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" });
    await D().update(S().conversations).set({ windowEndsAt: new Date(Date.now() - 8 * 86400_000) }).where(eq(S().conversations.id, conv.id));
    const late = await svc.sendMessage(conv.id, "Через неделю", { authorId: owner.id });
    expect(late.message.delivery).toBe("failed");
    expect(late.message.error).toMatch(/7 дней/);
  });

  it("Messenger: фото из композера — multipart с filedata", async () => {
    const conv = await convOf("messenger", "PSID1");
    await D().update(S().conversations).set({ windowEndsAt: new Date(Date.now() + 3600_000) }).where(eq(S().conversations.id, conv.id));
    calls.length = 0;
    const r = await out.sendFiles(conv.id, [{ buf: JPEG, name: "okno.jpg" }], "", { authorId: owner.id });
    expect(r.message.delivery).toBe("sent");
    const send = calls.find((c) => c.url.endsWith("/me/messages"))!;
    expect(send.body).toMatchObject({ recipient: JSON.stringify({ id: "PSID1" }), messaging_type: "RESPONSE", filedata: "file:okno.jpg:image/jpeg" });
  });
});

describe("Telegram и почта: файлы клиентов", () => {
  it("Telegram: фото клиента через getFile в приватное хранилище", async () => {
    await hooks.handleTelegramClient("polar", { update_id: 1, message: { message_id: 5, date: Math.floor(Date.now() / 1000), chat: { id: 777001 }, from: { id: 777001, first_name: "Мартиньш" }, caption: "Вот чек", photo: [{ file_id: "small", file_size: 10 }, { file_id: "big", file_size: 100 }] } });
    const conv = await convOf("telegram", "777001");
    const [m] = await msgsOf(conv.id);
    expect(m.text).toBe("Вот чек");
    expect(m.attachments[0]).toMatchObject({ kind: "image", mime: "image/jpeg" });
    expect(calls.some((c) => c.url.includes("getFile?file_id=big"))).toBe(true);
  });

  it("Postmark: PDF из письма — в переписке клиента", async () => {
    await hooks.handleEmail({ MessageID: "pm-1", FromFull: { Email: "ruta@example.lv", Name: "Рута" }, ToFull: [{ Email: "info@homestory.lv" }], Subject: "Размеры окон", TextBody: "Во вложении план", Attachments: [{ Name: "plan.pdf", Content: PDF.toString("base64"), ContentType: "application/pdf" }] });
    const conv = await convOf("email", "ruta@example.lv");
    const [m] = await msgsOf(conv.id);
    expect(m.attachments[0]).toMatchObject({ kind: "document", mime: "application/pdf", name: "plan.pdf" });
  });
});

describe("«Тест» и карточки «Каналов»", () => {
  it("Тест WhatsApp (Meta): только чтение — номер и подписка WABA; ни одного сообщения", async () => {
    const [a] = await D().select().from(S().channelAccounts).where(and(eq(S().channelAccounts.channel, "whatsapp"), eq(S().channelAccounts.externalId, "1110001")));
    calls.length = 0;
    const r = await admin.testAccount(a.id);
    expect(r).toMatchObject({ ok: true, status: "connected" });
    expect(r.message).toMatch(/HomeStory Riga/);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(expect.arrayContaining([expect.stringMatching(/\/1110001$/), expect.stringMatching(/\/5550001\/subscribed_apps$/)]));
  });

  it("карточки: WhatsApp по предприятиям, Gmail, Instagram, Messenger, бот, формы, лид-формы; «Пока в Битриксе»", async () => {
    const cards = await admin.channelCards();
    const wa = cards.filter((c) => c.channel === "whatsapp");
    expect(wa.map((c) => c.businesses[0]).sort()).toEqual(["homestory", "polar"]);
    expect(cards.some((c) => c.channel === "messenger" && c.status === "connected")).toBe(true);
    expect(cards.filter((c) => c.channel === "email").length).toBeGreaterThanOrEqual(2);
    expect(cards.some((c) => c.channel === "lead_ads")).toBe(true);
    const ig = cards.find((c) => c.channel === "instagram" && c.businesses[0] === "homestory")!;
    expect(ig.status).toBe("off"); // no account, no Bitrix import yet
    await D().insert(S().externalRefs).values({ system: "bitrix", kind: "contact", externalId: "1" });
    const again = await admin.channelCards();
    expect(again.find((c) => c.channel === "instagram" && c.businesses[0] === "homestory")!.status).toBe("bitrix");
    const waHs = again.find((c) => c.channel === "whatsapp" && c.businesses[0] === "homestory")!;
    await admin.updateAccount(waHs.accountId!, { inBitrix: true, defaultService: "order" });
    const third = await admin.channelCards();
    expect(third.find((c) => c.accountId === waHs.accountId)).toMatchObject({ status: "bitrix", defaultService: "order" });
    await expect(admin.updateAccount(waHs.accountId!, { defaultService: "tub_rent" })).rejects.toThrow(/сервиса нет/);
  });
});
