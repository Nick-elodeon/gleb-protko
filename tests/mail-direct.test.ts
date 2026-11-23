/**
 * Почта напрямую (Gmail / Google Workspace, без Postmark): подключение ящика (пароль приложения только зашифрованно, нигде в логах и
 * в базе открытым текстом), чтение INBOX по UID (первый раз — 30 дней тихо, дальше — живые письма), дедуп по Message-ID, свои письма
 * и роботы не создают клиентов, ответ уходит через SMTP с адреса ящика в той же переписке, статус «K из 7». IMAP и SMTP — подделки.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
delete process.env.POSTMARK_TOKEN; delete process.env.EMAIL_FROM_HOMESTORY; delete process.env.EMAIL_FROM_POLAR;
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: (...a: unknown[]) => enqueue(...(a as [])), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let creds: typeof import("@/lib/mail/creds");
let inbound: typeof import("@/lib/mail/inbound");
let transport: typeof import("@/lib/mail/transport");
let channels: typeof import("@/lib/crm/channels");
let svc: typeof import("@/lib/crm/service");
let hooks: typeof import("@/lib/crm/webhooks");
const D = () => dbm.db();
const S = () => dbm.schema;
const owner = { kind: "user" as const, id: null as unknown as string };

const BOX = "home@homestory-riga.com";
const PASS = "abcdefghijklmnop";
const PASS_SHOWN = "abcd efgh ijkl mnop";
const CLIENT = "ruta.lapa@example.lv";

// ------------------------------------------------------------------ fake IMAP / SMTP

type Letter = { uid: number; raw: string; date: Date };
const server = { letters: [] as Letter[], uidValidity: 7n as bigint, password: PASS, logins: 0, imapDown: false };
const sentMail: import("@/lib/mail/transport").SmtpMessage[] = [];
const authError = () => Object.assign(new Error("Command failed"), { authenticationFailed: true, responseText: "Invalid credentials (Failure)" });

function fakeImap(a: { address: string; password: string }): import("@/lib/mail/transport").ImapLike {
  const c: import("@/lib/mail/transport").ImapLike = {
    mailbox: false,
    async connect() {
      if (server.imapDown) throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
      if (a.address !== BOX || a.password !== server.password) throw authError();
      server.logins++;
    },
    async logout() { /* closed */ },
    async getMailboxLock() {
      const uids = server.letters.map((l) => l.uid);
      c.mailbox = { uidValidity: server.uidValidity, uidNext: (uids.length ? Math.max(...uids) : 0) + 1, exists: uids.length };
      return { release() { /* released */ } };
    },
    async search(q) {
      const all = server.letters.map((l) => l.uid).sort((x, y) => x - y);
      if (q.since) return server.letters.filter((l) => l.date >= (q.since as Date)).map((l) => l.uid);
      const from = Number(String(q.uid).split(":")[0]);
      const r = all.filter((u) => u >= from);
      return r.length ? r : all.slice(-1); // IMAP: «n:*» always returns at least the last message
    },
    async fetchOne(seq) {
      const l = server.letters.find((x) => x.uid === Number(seq));
      return l ? { uid: l.uid, source: Buffer.from(l.raw), internalDate: l.date } : false;
    },
  };
  return c;
}
function fakeSmtp(a: { address: string; password: string }): import("@/lib/mail/transport").SmtpLike {
  return {
    async verify() { if (a.password !== server.password) throw Object.assign(new Error("Invalid login: 535-5.7.8 Username and Password not accepted"), { code: "EAUTH", responseCode: 535 }); return true; },
    async sendMail(m) {
      if (a.password !== server.password) throw Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535 });
      sentMail.push(m); return { messageId: m.messageId, accepted: [m.to] };
    },
  };
}

const DAY = 86_400_000;
function letter(uid: number, o: { from: string; name?: string; subject: string; body: string; id?: string; daysAgo?: number; headers?: string[]; to?: string }): Letter {
  const date = new Date(Date.now() - (o.daysAgo ?? 0) * DAY);
  const raw = [
    `From: ${o.name ? `"${o.name}" ` : ""}<${o.from}>`, `To: ${o.to ?? BOX}`, `Subject: =?UTF-8?B?${Buffer.from(o.subject).toString("base64")}?=`,
    `Message-ID: <${o.id ?? `m${uid}@mail.example.lv`}>`, `Date: ${date.toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit", ...(o.headers ?? []), "", o.body,
  ].join("\r\n");
  return { uid, raw, date };
}

async function wholeDatabaseText(): Promise<string> {
  const tables = ["integration_credentials", "audit_log", "domain_events", "webhook_events", "messages", "conversations", "contacts", "activities"];
  let out = "";
  for (const tb of tables) out += JSON.stringify(await D().execute(sql.raw(`select * from ${tb}`)));
  return out;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  transport = await import("@/lib/mail/transport");
  transport.setImapFactory(async (a) => fakeImap(a));
  transport.setSmtpFactory(async (a) => fakeSmtp(a));
  creds = await import("@/lib/mail/creds");
  inbound = await import("@/lib/mail/inbound");
  channels = await import("@/lib/crm/channels");
  svc = await import("@/lib/crm/service");
  hooks = await import("@/lib/crm/webhooks");
  (await import("@/lib/env")).resetEnvCache();
});
afterAll(async () => { transport.setImapFactory(null); transport.setSmtpFactory(null); await dbm.closeDb(); });

async function reset() {
  await resetDb();
  server.letters = []; server.uidValidity = 7n; server.password = PASS; server.logins = 0; server.imapDown = false;
  sentMail.length = 0;
}
const boxRow = async () => (await creds.listMailboxRows())[0];
const connect = (business: "homestory" | "polar" = "homestory") => creds.connectMailbox({ address: "Home@HomeStory-Riga.com", password: PASS_SHOWN, business, actor: owner });

// ------------------------------------------------------------------ 1. connection

describe("подключение ящика", () => {
  beforeEach(reset);

  it("адрес + пароль приложения: реальный вход в IMAP и SMTP; пароль только зашифрованно, не в журнале и не в ответе", async () => {
    const logs: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }));
    await expect(creds.connectMailbox({ address: "не адрес", password: PASS, business: "homestory", actor: owner })).rejects.toThrow(/адрес почты/);
    await expect(creds.connectMailbox({ address: BOX, password: "MyGmailPassword1", business: "homestory", actor: owner })).rejects.toThrow(/16 латинских букв/);
    await expect(creds.connectMailbox({ address: BOX, password: "zzzzzzzzzzzzzzzz", business: "homestory", actor: owner })).rejects.toThrow(/Google не принял адрес или пароль приложения/);
    expect(await creds.listMailboxes()).toHaveLength(0);
    const v = await connect();
    expect(v).toMatchObject({ address: BOX, business: "homestory", status: "active", health: "ok", received: 0, firstSyncDone: false });
    expect(JSON.stringify(v)).not.toContain(PASS);
    expect(server.logins).toBe(1);
    for (const s of spies) s.mockRestore();
    const all = await wholeDatabaseText();
    expect(all).not.toContain(PASS);
    expect(all).not.toContain("zzzzzzzzzzzzzzzz");
    expect(logs.join("\n")).not.toContain(PASS);
    const [row] = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.provider, "mail_box"));
    expect(row.secretCipher).toBeTruthy();
    expect(row.authMode).toBe("app_password");
    expect(JSON.stringify(row.meta)).not.toMatch(/password|pass"|abcdefgh/i);
    expect(await creds.mailAuthOf(row)).toEqual({ address: BOX, password: PASS });
  });

  it("тот же адрес второй раз заменяет старое подключение; «Проверить» и «Отключить»", async () => {
    await connect();
    await connect();
    const rows = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.provider, "mail_box"));
    expect(rows.filter((r) => r.status === "active")).toHaveLength(1);
    expect(rows.find((r) => r.status === "revoked")?.secretCipher).toBeNull();
    const box = await boxRow();
    expect(await creds.checkMailbox(box.id)).toMatchObject({ ok: true, message: expect.stringContaining(BOX) });
    server.password = "otherotherotherr"; // the owner deleted the app password in Google
    const bad = await creds.checkMailbox(box.id);
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/Google не принял/);
    expect((await boxRow()).health).toBe("broken");
    expect(await creds.mailboxReady("homestory")).toBe(false);
    expect(await creds.disconnectMailbox(box.id, owner)).toBe(true);
    expect(await creds.listMailboxes()).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ 2. inbound

describe("входящие по IMAP", () => {
  beforeEach(reset);

  it("первый раз: письма за 30 дней тихо (без задач, без «ждёт ответа», без событий); старше 30 дней, роботы и чужие рассылки — нет", async () => {
    server.letters = [
      letter(1, { from: "old@example.lv", subject: "Старое", body: "давно", daysAgo: 40 }),
      letter(2, { from: CLIENT, name: "Rūta Lapa", subject: "Шторы в гостиную", body: "Здравствуйте! Нужны шторы на 3 окна.\n\nOn Mon, 1 Nov 2026 at 10:00, HomeStory <home@homestory-riga.com> wrote:\n> Добрый день", daysAgo: 5 }),
      letter(3, { from: "no-reply@accounts.google.com", subject: "Security alert", body: "x", daysAgo: 3 }),
      letter(4, { from: "news@shop.example.com", subject: "Скидки", body: "-50%", daysAgo: 2, headers: ["List-Unsubscribe: <mailto:u@shop.example.com>"] }),
    ];
    await connect();
    const r = await inbound.pollMailboxes();
    expect(r).toMatchObject({ boxes: 1, stored: 1, failed: 0, errors: 0 });
    const contacts = await D().select().from(S().contacts);
    expect(contacts.map((c) => c.email)).toEqual([CLIENT]);
    expect(contacts[0].name).toBe("Rūta Lapa");
    const [conv] = await D().select().from(S().conversations);
    expect(conv).toMatchObject({ business: "homestory", channel: "email", externalId: CLIENT, unread: 0, slaDueAt: null });
    const msgs = await D().select().from(S().messages);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].externalId).toBe("em:m2@mail.example.lv");
    expect(msgs[0].text).toContain("Тема: Шторы в гостиную");
    expect(msgs[0].text).toContain("Нужны шторы на 3 окна.");
    expect(msgs[0].text).not.toContain("Добрый день"); // the quoted history is cut
    expect(await D().select().from(S().tasks)).toHaveLength(0);
    expect(await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "conversation.message_received"))).toHaveLength(0);
    const m = creds.mailboxMeta(await boxRow());
    expect(m).toMatchObject({ lastUid: 4, backfillUntilUid: 4, uidValidity: "7", firstSyncDone: true, received: 1, lastError: null });
  });

  it("дальше — живые письма по UID: «ждёт ответа» и событие; повтор Message-ID и свои письма не дублируются; рассылка известного клиента — тихо", async () => {
    server.letters = [letter(2, { from: CLIENT, subject: "Шторы", body: "Нужны шторы", daysAgo: 5 })];
    await connect();
    await inbound.pollMailboxes();
    server.letters.push(
      letter(5, { from: CLIENT, subject: "Re: Шторы", body: "Когда можно замер?", id: "reply5@mail.example.lv" }),
      letter(6, { from: CLIENT, subject: "Шторы", body: "Нужны шторы", id: "m2@mail.example.lv" }), // the same letter again (copied into INBOX)
      letter(7, { from: BOX, subject: "Re: Шторы", body: "наш ответ", id: "gp.1234@homestory-riga.com", to: CLIENT }),
      letter(8, { from: CLIENT, subject: "Автоответ", body: "Я в отпуске", headers: ["Auto-Submitted: auto-replied"] }),
    );
    const r = await inbound.pollMailboxes();
    expect(r.stored).toBe(2); // 5 (live) and 8 (quiet: the client is known)
    const msgs = await D().select().from(S().messages).orderBy(S().messages.createdAt);
    expect(msgs.map((x) => x.externalId).sort()).toEqual(["em:m2@mail.example.lv", "em:m8@mail.example.lv", "em:reply5@mail.example.lv"]);
    const [conv] = await D().select().from(S().conversations);
    expect(conv.unread).toBe(1);
    expect(conv.slaDueAt).not.toBeNull();
    expect(await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "conversation.message_received"))).toHaveLength(1);
    expect(await D().select().from(S().contacts)).toHaveLength(1);
    expect(creds.mailboxMeta(await boxRow()).lastUid).toBe(8);
    // nothing new: the «n:*» answer (the last letter again) is ignored
    expect((await inbound.pollMailboxes()).stored).toBe(0);
    // nothing was sent to anyone
    expect(sentMail).toHaveLength(0);
  });

  it("сменился UIDVALIDITY — 30 дней читаются заново тихо, без дублей; Google не принял пароль — ящик «войдите заново»", async () => {
    server.letters = [letter(2, { from: CLIENT, subject: "Шторы", body: "Нужны шторы", daysAgo: 5 })];
    await connect();
    await inbound.pollMailboxes();
    server.uidValidity = 99n;
    server.letters = [letter(1, { from: CLIENT, subject: "Шторы", body: "Нужны шторы", daysAgo: 5, id: "m2@mail.example.lv" }), letter(2, { from: "anna@example.lv", subject: "Цена", body: "Сколько?", daysAgo: 1, id: "anna1@mail.example.lv" })];
    expect((await inbound.pollMailboxes()).stored).toBe(1);
    expect(await D().select().from(S().messages)).toHaveLength(2);
    expect((await D().select().from(S().conversations)).every((c) => c.unread === 0)).toBe(true);
    expect(creds.mailboxMeta(await boxRow())).toMatchObject({ uidValidity: "99", lastUid: 2 });
    server.imapDown = true;
    const down = await inbound.pollMailboxes();
    expect(down.errors).toBe(1);
    expect((await boxRow()).health).toBe("ok"); // the network is not the password
    expect(creds.mailboxMeta(await boxRow()).lastError).toMatch(/Не удалось связаться с Gmail/);
    server.imapDown = false; server.password = "deleteddeleteddd";
    await inbound.pollMailboxes();
    expect((await boxRow()).health).toBe("broken");
    expect(creds.mailboxMeta(await boxRow()).lastError).toMatch(/Google не принял/);
    expect((await inbound.pollMailboxes()).boxes).toBe(0); // a refused box is not knocked on every 2 minutes
  });

  it("большой первый импорт продолжается со следующего запуска и остаётся тихим", async () => {
    const n = inbound.MAX_PER_RUN + 5;
    server.letters = Array.from({ length: n }, (_, i) => letter(i + 1, { from: `c${i}@example.lv`, subject: `Письмо ${i}`, body: "текст", daysAgo: 10 }));
    await connect();
    expect((await inbound.pollMailboxes()).stored).toBe(inbound.MAX_PER_RUN);
    expect(creds.mailboxMeta(await boxRow()).firstSyncDone).toBe(false);
    expect((await inbound.pollMailboxes()).stored).toBe(5);
    expect(creds.mailboxMeta(await boxRow())).toMatchObject({ firstSyncDone: true, lastUid: n });
    expect(await D().select().from(S().tasks)).toHaveLength(0);
    expect((await D().select().from(S().conversations)).every((c) => c.unread === 0)).toBe(true);
  });
});

// ------------------------------------------------------------------ 3. outbound

describe("ответ через SMTP", () => {
  beforeEach(reset);

  it("канал почты доступен с ящиком; ответ уходит с адреса ящика в той же переписке (In-Reply-To / References, «Re:»)", async () => {
    expect(await channels.channelReady("homestory", "email")).toBe(false);
    server.letters = [letter(2, { from: CLIENT, subject: "Шторы", body: "Нужны шторы", daysAgo: 5 })];
    await connect();
    expect(await channels.channelReady("homestory", "email")).toBe(true);
    expect(await channels.channelReady("polar", "email")).toBe(false);
    expect(channels.channelConfigured("homestory", "email", await channels.mailboxBusinesses())).toBe(true);
    await inbound.pollMailboxes();
    server.letters.push(letter(3, { from: CLIENT, subject: "Re: Шторы", body: "Когда замер?", id: "r3@mail.example.lv" }));
    await inbound.pollMailboxes();
    const [conv] = await D().select().from(S().conversations);
    const r = await svc.sendMessage(conv.id, "Завтра в 10:00 подойдёт?");
    expect(r.message.delivery).toBe("sent");
    expect(r.message.externalId).toMatch(/^gp\..+@homestory-riga\.com$/);
    expect(sentMail).toHaveLength(1);
    expect(sentMail[0]).toMatchObject({
      from: { name: "HomeStory", address: BOX }, to: CLIENT, subject: "Re: Шторы", text: "Завтра в 10:00 подойдёт?",
      inReplyTo: "<r3@mail.example.lv>", references: ["<m2@mail.example.lv>", "<r3@mail.example.lv>"],
    });
    // our own copy, if Gmail ever puts it into INBOX, is not a client letter
    server.letters.push(letter(4, { from: BOX, subject: "Re: Шторы", body: "Завтра в 10:00 подойдёт?", id: String(r.message.externalId), to: CLIENT }));
    expect((await inbound.pollMailboxes()).stored).toBe(0);
  });

  it("отказ SMTP — сообщение «не доставлено» с понятной причиной, ящик «войдите заново»", async () => {
    server.letters = [letter(2, { from: CLIENT, subject: "Шторы", body: "Нужны шторы", daysAgo: 5 })];
    await connect();
    await inbound.pollMailboxes();
    const [conv] = await D().select().from(S().conversations);
    server.password = "revokedrevokedre";
    const r = await svc.sendMessage(conv.id, "Ответ");
    expect(r.message.delivery).toBe("failed");
    expect(r.message.error).toMatch(/Google не принял/);
    expect(await channels.channelReady("homestory", "email")).toBe(false);
  });
});

// ------------------------------------------------------------------ 4. «K из 7» and the parts

describe("статус и мелочи", () => {
  beforeEach(reset);

  it("«Почта для писем клиентам»: подключена при рабочем ящике или Postmark; без них — кнопка «Подключить» на /settings/mail", async () => {
    const { loadConnectionFacts } = await import("@/lib/integrations/status");
    const { setupRows } = await import("@/lib/today/setup");
    const s = { userId: "00000000-0000-0000-0000-000000000001", role: "owner", businesses: ["polar", "homestory"] } as never;
    expect((await loadConnectionFacts(s)).email).toBe(false);
    await connect("polar");
    expect((await loadConnectionFacts(s)).email).toBe(true);
    const base = { ai: false, telegram: false, twofa: false, instagram: false, metaActive: false, metaWrite: false, googleApi: false, googleData: false, altegio: false };
    expect(setupRows({ ...base, email: true }).find((r) => r.key === "email")?.status).toBe("done");
    const off = setupRows({ ...base, email: false }).find((r) => r.key === "email");
    expect(off).toMatchObject({ status: "todo", action: { href: "/settings/mail" } });
    process.env.POSTMARK_TOKEN = "pm"; (await import("@/lib/env")).resetEnvCache();
    try {
      await creds.disconnectMailbox((await boxRow()).id, owner);
      expect((await loadConnectionFacts(s)).email).toBe(true);
    } finally { delete process.env.POSTMARK_TOKEN; (await import("@/lib/env")).resetEnvCache(); }
  });

  it("разбор: цитата обрезается, роботы и рассылки распознаются, ошибки Google переводятся в слова", () => {
    expect(inbound.stripQuoted("Да, подходит.\n\nOn Tue, 3 Nov 2026 at 09:00, HomeStory\n<home@homestory-riga.com> wrote:\n> Подходит?")).toBe("Да, подходит.");
    expect(inbound.stripQuoted("Labi\n\n2026. gada 3. nov., plkst. 09:00 HomeStory rakstīja:\n> ?")).toBe("Labi");
    expect(inbound.stripQuoted("> только цитата")).toBe("> только цитата");
    expect(hooks.mailKind({ from: "noreply@x.lv" })).toBe("skip");
    expect(hooks.mailKind({ from: "MAILER-DAEMON@googlemail.com" })).toBe("skip");
    expect(hooks.mailKind({ from: "a@b.lv", own: new Set(["a@b.lv"]) })).toBe("skip");
    expect(hooks.mailKind({ from: "a@b.lv", headers: [{ Name: "Precedence", Value: "bulk" }] })).toBe("bulk");
    expect(hooks.mailKind({ from: "a@b.lv", headers: new Map([["list-id", "x"]]) })).toBe("bulk");
    expect(hooks.mailKind({ from: "a@b.lv", headers: [{ Name: "Auto-Submitted", Value: "no" }] })).toBe("normal");
    expect(transport.mailErrorCode({ responseText: "[ALERT] Application-specific password required: https://support.google.com/accounts/answer/185833 (Failure)" })).toBe("app_password");
    expect(transport.mailErrorCode({ responseText: "[ALERT] Your account is not enabled for IMAP use." })).toBe("imap_off");
    expect(transport.mailErrorCode({ code: "EAUTH", responseCode: 535 })).toBe("auth");
    expect(transport.mailErrorCode({ code: "ENOTFOUND" })).toBe("network");
    expect(transport.mailErrorText("app_password", "imap")).toMatch(/пароль приложения/);
  });

  it("Postmark идёт через тот же обработчик: дедуп, робот не создаёт клиента", async () => {
    process.env.EMAIL_FROM_HOMESTORY = "HomeStory <hi@homestory.lv>"; (await import("@/lib/env")).resetEnvCache();
    try {
      const p = { MessageID: "pm-1", From: CLIENT, To: "hi@homestory.lv", Subject: "Вопрос", TextBody: "Цена?" };
      expect(await hooks.handleEmail(p)).toBe(1);
      expect(await hooks.handleEmail(p)).toBe(1);
      expect(await hooks.handleEmail({ ...p, MessageID: "pm-2", From: "noreply@service.example" })).toBe(0);
      expect(await D().select().from(S().messages)).toHaveLength(1);
      expect(await D().select().from(S().contacts).where(and(eq(S().contacts.email, "noreply@service.example")))).toHaveLength(0);
    } finally { delete process.env.EMAIL_FROM_HOMESTORY; (await import("@/lib/env")).resetEnvCache(); }
  });
});

describe("страж", () => {
  it("«доступен ли канал» везде учитывает ящик: синхронный channelConfigured — только в channels.ts и с mailboxBusinesses()", () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
    const bad = walk(join(process.cwd(), "src")).filter((f) => !f.endsWith("lib/crm/channels.ts"))
      .filter((f) => { const src = readFileSync(f, "utf8"); return /channelConfigured\(/.test(src) && !/mailboxBusinesses\(\)/.test(src); });
    expect(bad).toEqual([]);
  });
});
