/**
 * M1 review (docs/council/mkt/14-m1-review.md), pool and bot side: who may press the batch keyboard, AI closed again by «есть люди»,
 * a viewer's list, bytes vs the declared MIME, the claim of a source file, the Bot API volume paths, new linter wordings.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeTelegram, jpegSeed, mkMaterial } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let bot: typeof import("@/lib/bot");
const tg = fakeTelegram();
const D = () => dbm.db();
const S = () => dbm.schema;
let upd = 1000;
const OWNER_CHAT = 777; // allow-listed (TELEGRAM_ALLOWED_CHAT_IDS) and linked to the owner
const MGR_CHAT = 4242; // a Polar manager in a private chat
const press = (chat: number, data: string, o: { from?: number; type?: string } = {}) =>
  bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: o.from ?? chat }, message: { chat: { id: chat, type: o.type ?? "private" }, message_id: 1 } } } as never);
const send = (chat: number, fileId: string, extra: Record<string, unknown> = {}) =>
  bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: chat, type: "private" }, from: { id: chat }, date: Math.floor(Date.now() / 1000), photo: [{ file_id: fileId, file_unique_id: `U${fileId}`, file_size: 5000 }], ...extra } } as never);
const coll = async (id: string) => (await D().select().from(S().materialCollections).where(eq(S().materialCollections.id, id)))[0];

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  bot = await import("@/lib/bot");
  (await import("@/lib/telegram")).setTelegramFetch(tg.fetch);
  await D().insert(S().users).values([
    { email: "o@t", name: "Owner", role: "owner", job: "owner" as never, passwordHash: "x", telegramChatId: String(OWNER_CHAT) },
    { email: "m@t", name: "Mgr", role: "manager", job: "manager" as never, passwordHash: "x", businesses: ["polar"], telegramChatId: String(MGR_CHAT) },
  ]);
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(() => tg.reset());

describe("batch keyboard: the presser, the chat of the batch, the business scope", () => {
  it("a stranger pressing in an allow-listed GROUP cannot answer; the owner (from.id allow-listed) can", async () => {
    tg.addFile("g1", await jpegSeed(1));
    await send(OWNER_CHAT, "g1");
    const [c] = await D().select().from(S().materialCollections);
    await press(OWNER_CHAT, `pb:pk:${c.id}`, { from: 99999, type: "group" });
    expect((await coll(c.id)).peopleOk).toBe(false);
    expect(tg.answers.at(-1)).not.toMatch(/Записал|Отмечено/);
    await press(OWNER_CHAT, `pb:bp:${c.id}`);
    expect((await coll(c.id)).business).toBe("polar");
  });
  it("a forged callback for a batch of ANOTHER chat is refused", async () => {
    const [c] = await D().select().from(S().materialCollections).where(eq(S().materialCollections.chatId, String(OWNER_CHAT)));
    await press(MGR_CHAT, `pb:bh:${c.id}`);
    expect((await coll(c.id)).business).toBe("polar");
    expect(tg.answers.at(-1)).toBe("Эта кнопка вам недоступна. Откройте панель или попросите владельца открыть доступ.");
  });
  it("a Polar manager cannot move their batch to HomeStory", async () => {
    const [c] = await D().insert(S().materialCollections).values({ sourceRef: `tg:${MGR_CHAT}:win:1`, chatId: String(MGR_CHAT) }).returning();
    await press(MGR_CHAT, `pb:bh:${c.id}`);
    expect((await coll(c.id)).business).toBeNull();
    await press(MGR_CHAT, `pb:bp:${c.id}`);
    expect((await coll(c.id)).business).toBe("polar");
    await press(MGR_CHAT, `pb:bg:${c.id}`); // «Общее» is visible to HomeStory too
    expect((await coll(c.id)).business).toBe("polar");
  });
});

describe("AI is closed again when people appear", () => {
  it("bot «есть люди» clears an earlier ai_allowed of the batch's materials", async () => {
    const { setBatchAnswers } = await import("@/lib/pool/collections");
    const { aiMayDescribe } = await import("@/lib/pool/gate");
    const m = await mkMaterial({ business: "polar", peopleState: "none", peopleSource: "human", aiAllowed: true });
    const [c] = await D().insert(S().materialCollections).values({ sourceRef: "tg:1:win:ai", chatId: "1" }).returning();
    await D().insert(S().materialCollectionItems).values({ collectionId: c.id, materialId: m.id });
    await setBatchAnswers(c.id, { people: "present" }, { id: null });
    const [after] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, m.id));
    expect(after).toMatchObject({ peopleState: "present", aiAllowed: false });
    expect(aiMayDescribe(after, { describePeopleless: true }).ok).toBe(false);
  });
  it("one panel patch «есть люди» + «можно ИИ» is refused; «есть люди» alone clears ai_allowed", async () => {
    const { patchMaterial } = await import("@/lib/pool/actions");
    const [owner] = await D().select().from(S().users).where(eq(S().users.email, "o@t"));
    const { sessionFromUser } = await import("@/lib/auth");
    const s = { ...(await sessionFromUser(owner)), stepUpUntil: Date.now() + 60_000 };
    const m = await mkMaterial({ business: "polar", peopleState: "none", peopleSource: "human" });
    await expect(patchMaterial(s, m.id, { peopleState: "present", aiAllowed: true })).rejects.toThrow(/ИИ/);
    await expect(patchMaterial(s, m.id, { aiAllowed: true })).resolves.toMatchObject({ aiAllowed: true });
    await expect(patchMaterial(s, m.id, { peopleState: "present" })).resolves.toMatchObject({ aiAllowed: false });
    await expect(patchMaterial(s, m.id, { note: "после травмы спины" , aiAllowed: true })).rejects.toThrow(/ИИ/);
  });
});

describe("viewer list", () => {
  it("no possible minors, no notes with health data, no text/voice bodies", async () => {
    const { listMaterials, poolCounts } = await import("@/lib/pool/query");
    const viewer = { userId: "00000000-0000-4000-8000-0000000000f1", role: "viewer", name: "v", job: null, businesses: ["polar"], flags: {}, features: {}, approveLimitCents: null } as never;
    await D().delete(S().materialItems);
    const ok = await mkMaterial({ business: "polar", peopleState: "none" });
    const kid = await mkMaterial({ business: "polar", peopleState: "none", minorsPossible: true });
    const med = await mkMaterial({ business: "polar", peopleState: "none", sensitive: true, note: "диагноз" });
    const txt = await mkMaterial({ business: "polar", peopleState: "none", kind: "text", body: "заметка" });
    const ids = (await listMaterials(viewer, { biz: ["polar"] })).items.map((i) => i.id);
    expect(ids).toEqual([ok.id]);
    expect(ids).not.toContain(kid.id); expect(ids).not.toContain(med.id); expect(ids).not.toContain(txt.id);
    expect((await poolCounts(viewer, ["polar"])).inbox).toBeLessThanOrEqual(1);
  });
});

describe("bytes decide, not the declared MIME", () => {
  it("sniffBytes", async () => {
    const { sniffBytes } = await import("@/lib/pool/sniff");
    expect(sniffBytes(await jpegSeed(3))?.kind).toBe("image");
    expect(sniffBytes(Buffer.from("PK\u0003\u0004zipzipzip"))).toBeNull();
    expect(sniffBytes(Buffer.from("#EXTM3U\n#EXTINF:1,\nhttp://169.254.169.254/latest"))).toBeNull();
    expect(sniffBytes(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffBytes(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom0000")]))?.kind).toBe("video");
    expect(sniffBytes(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic0000")]))?.kind).toBe("image");
    expect(sniffBytes(Buffer.from("OggS\u0000\u0002"))?.kind).toBe("audio");
  });
  it("a ZIP / playlist declared as video/mp4 or image/jpeg never reaches a decoder or the storage", async () => {
    const { ingestMaterial } = await import("@/lib/pool/ingest");
    const { MediaMismatchError } = await import("@/lib/pool/sniff");
    const dir = await mkdtemp(path.join(tmpdir(), "m1rev-"));
    for (const [name, mime, body] of [["a.mp4", "video/mp4", "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\nfile:///etc/passwd\n"], ["b.jpg", "image/jpeg", "PK\u0003\u0004 not an image"], ["c.heic", "image/heic", "push graphic-context\nviewbox 0 0 640 480\n"]] as const) {
      const p = path.join(dir, name);
      await writeFile(p, body);
      const buf = Buffer.from(body);
      await expect(ingestMaterial({ externalId: `x-${name}`, filePath: p, sha256: createHash("sha256").update(buf).digest("hex"), size: buf.length, mime, name }))
        .rejects.toBeInstanceOf(MediaMismatchError);
    }
    expect(await D().select().from(S().assets).where(eq(S().assets.originalName, "a.mp4"))).toHaveLength(0);
  });
});

describe("source-file claim and the Bot API volume", () => {
  it("a row being fetched right now is not taken a second time; a stale one is", async () => {
    const { processSourceFile, STALE_FETCH_MS } = await import("@/lib/pool/tg-fetch");
    const [r] = await D().insert(S().materialSourceFiles).values({ externalId: "busy-1", state: "fetching", fileId: "nope", lastSeenAt: new Date() }).returning();
    expect(await processSourceFile(r.id)).toBe("noop");
    await D().update(S().materialSourceFiles).set({ lastSeenAt: new Date(Date.now() - STALE_FETCH_MS - 1000) }).where(eq(S().materialSourceFiles.id, r.id));
    await expect(processSourceFile(r.id)).rejects.toThrow(); // claimed; the fake Telegram has no such file → retry path
    const [after] = await D().select().from(S().materialSourceFiles).where(eq(S().materialSourceFiles.id, r.id));
    expect(after.attempts).toBe(1);
  });
  it("only `<dir>/<file>` of the file directories is mapped: never td.binlog or the server's own data", async () => {
    const T = await import("@/lib/telegram");
    const TOKEN = "123:TEST";
    expect(T.mapLocalPath(`/var/lib/telegram-bot-api/${TOKEN}/documents/file_3.mov`, "/mnt/b", TOKEN)).toBe(`/mnt/b/${TOKEN}/documents/file_3.mov`);
    expect(() => T.mapLocalPath(`/var/lib/telegram-bot-api/${TOKEN}/td.binlog`, "/mnt/b", TOKEN)).toThrow(/вне каталога/);
    expect(() => T.mapLocalPath(`/var/lib/telegram-bot-api/${TOKEN}/db/td.binlog`, "/mnt/b", TOKEN)).toThrow(/вне каталога/);
    expect(() => T.mapLocalPath(`/var/lib/telegram-bot-api/${TOKEN}/secret/x`, "/mnt/b", TOKEN)).toThrow(/вне каталога/);
  });
  it("the file service confines the same way", async () => {
    process.env.BOT_API_DIR = "/srv/botapi";
    const files = await import("../docker/bot-api/files.mjs" as string) as { confine(p: string): string | null };
    expect(files.confine("/srv/botapi/123:T/videos/file_1.mp4")).toBe("/srv/botapi/123:T/videos/file_1.mp4");
    expect(files.confine("/srv/botapi/123:T/td.binlog")).toBeNull();
    expect(files.confine("/srv/botapi/123:T/db/x")).toBeNull();
    expect(files.confine("/srv/botapi/../etc/videos/passwd")).toBeNull();
  });
});

describe("linter: Polar promises the first dictionary missed", () => {
  it("block / warn on new wordings; legitimate texts stay clean", async () => {
    const { lintText, blocking } = await import("@/lib/marketing/creative/lint");
    const stop = (t: string) => blocking(lintText({ business: "polar", text: t }), "polar").length > 0;
    for (const t of ["Купель избавит от боли в спине", "Холод избавляет от отёков", "Помогает при болях в суставах", "Сауна сжигает жир", "Natural pain relief", "Relieves back pain", "Palīdz pret sāpēm", "Atbrīvo no sāpēm"]) expect(stop(t), t).toBe(true);
    for (const t of ["Больше энергии с утра", "Приходите за ощущением бодрости", "Treat yourself to a calm evening", "Atjaunots grafiks: no 8 līdz 22", "Не боль, а бодрость"]) expect(stop(t), t).toBe(false);
  });
});
