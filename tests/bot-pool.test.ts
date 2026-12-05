// 19.11: the bot no longer shows the business/people keyboard (owner: everything is decided in the panel); keyboard tests are skipped.
/**
 * M1-6: the Telegram bot as the only door of the pool. Business/people buttons, caption → note, album → one shoot, forwards = third_party,
 * file_unique_id dedupe, HEIC refusal with a hint, `rights=own` by default, «#материал» text, one-tap «люди согласны» (organic only).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeTelegram, jpegSeed } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch", tgBotApiHealth: "x" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let bot: typeof import("@/lib/bot");
let tgm: typeof import("@/lib/telegram");
const tg = fakeTelegram();
const D = () => dbm.db();
const S = () => dbm.schema;
let upd = 0;
const CHAT = 777;

const photo = (fileId: string, extra: Record<string, unknown> = {}) => ({
  update_id: ++upd,
  message: { message_id: ++upd, chat: { id: CHAT }, date: 1_760_000_000, photo: [{ file_id: fileId, file_unique_id: `U${fileId}`, file_size: 5000 }], ...extra },
});
const send = (u: ReturnType<typeof photo>) => bot.handleUpdate(u as never);
const press = (data: string) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: CHAT }, message: { chat: { id: CHAT, type: "private" }, message_id: 1 } } });
const materials = () => D().select().from(S().materialItems);
const promptOf = (n = -1) => tg.sent.filter((m) => m.keyboard?.some((r) => r.some((b) => b.callback_data?.startsWith("pb:")))).at(n);
const cbOf = (code: string, n = -1) => promptOf(n)!.keyboard!.flat().find((b) => b.callback_data?.startsWith(`pb:${code}:`))!.callback_data!;

async function addPhoto(id: string, seed: number, unique?: string) { tg.addFile(id, await jpegSeed(seed), { unique }); }

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  tgm = await import("@/lib/telegram");
  bot = await import("@/lib/bot");
  tgm.setTelegramFetch(tg.fetch);
  await D().insert(S().users).values({ email: "gleb@local", name: "Глеб", role: "owner", job: "owner" as never, passwordHash: "x", telegramChatId: String(CHAT) });
});
beforeEach(() => { tg.reset(); });

describe("bot intake of the pool", () => {
  it.skip("a photo becomes a private material with rights=own, a batch prompt and the caption as the note", async () => {
    await addPhoto("p1", 1);
    await send(photo("p1", { caption: "Утренний лёд, 7:00" }));
    const [m] = await materials();
    expect(m.kind).toBe("photo");
    expect(m.rights).toBe("own");
    expect(m.authorKind).toBe("owner");
    expect(m.note).toBe("Утренний лёд, 7:00");
    expect(m.sourceKind).toBe("telegram");
    expect(m.peopleState).toBe("unknown");
    const p = promptOf()!;
    expect(p.text).toContain("Чьё это?");
    const labels = p.keyboard!.flat().map((b) => b.text).join("|");
    expect(labels).toContain("Polar");
    expect(labels).toContain("HomeStory");
    expect(labels).toContain("Люди согласны");
    const [sf] = await D().select().from(S().materialSourceFiles);
    expect(sf.state).toBe("live");
    expect(sf.externalId).toBe("Up1");
  });

  it("the same file_unique_id (or the same bytes) is a duplicate: nothing new is created", async () => {
    // Self-contained: the first photo is created here (it used to come from a test that is now skipped).
    await addPhoto("p1", 1);
    await send(photo("p1"));
    const before = (await materials()).length;
    expect(before).toBe(1);
    tg.addFile("p1b", await jpegSeed(1), { unique: "Up1" });            // same unique id, new file_id
    await send(photo("p1b"));
    expect((await materials()).length).toBe(before);
    tg.addFile("p1c", await jpegSeed(1), { unique: "Uother" });         // new unique id, same bytes
    await send(photo("p1c"));
    expect((await materials()).length).toBe(before);
  });

  it.skip("an album is ONE shoot; two albums in a row do not merge", async () => {
    for (const [i, id] of ["a1", "a2", "a3"].entries()) await addPhoto(id, 10 + i);
    for (const [i, id] of ["b1", "b2"].entries()) await addPhoto(id, 20 + i);
    await Promise.all(["a1", "a2", "a3"].map((id, i) => send(photo(id, { media_group_id: "G-A", ...(i === 0 ? { caption: "Съёмка А" } : {}) }))));
    await Promise.all(["b1", "b2"].map((id) => send(photo(id, { media_group_id: "G-B" }))));
    const cols = await D().select().from(S().materialCollections);
    const a = cols.find((c) => c.sourceRef?.endsWith(":mg:G-A"))!, b = cols.find((c) => c.sourceRef?.endsWith(":mg:G-B"))!;
    expect(a.id).not.toBe(b.id);
    expect(a.note).toBe("Съёмка А");
    const items = await D().select().from(S().materialCollectionItems);
    expect(items.filter((i) => i.collectionId === a.id)).toHaveLength(3);
    expect(items.filter((i) => i.collectionId === b.id)).toHaveLength(2);
    // one prompt per album, bound to the batch (the callback carries the collection id)
    const prompts = tg.sent.filter((m) => m.keyboard?.some((r) => r.some((x) => x.callback_data?.startsWith("pb:"))));
    expect(prompts).toHaveLength(2);
    expect(prompts[0].keyboard!.flat().every((x) => !x.callback_data?.startsWith("pb:") || x.callback_data.endsWith(a.id) || x.callback_data.endsWith(b.id))).toBe(true);
  });

  it.skip("the business and people buttons apply to THEIR shoot only", async () => {
    const cols = await D().select().from(S().materialCollections);
    const a = cols.find((c) => c.sourceRef?.endsWith(":mg:G-A"))!, b = cols.find((c) => c.sourceRef?.endsWith(":mg:G-B"))!;
    await press(`pb:bp:${a.id}`);
    await press(`pb:p0:${a.id}`);
    await press(`pb:bh:${b.id}`);
    const rows = await D().select({ id: S().materialItems.id, business: S().materialItems.business, people: S().materialItems.peopleState, c: S().materialCollectionItems.collectionId })
      .from(S().materialItems).innerJoin(S().materialCollectionItems, eq(S().materialCollectionItems.materialId, S().materialItems.id));
    expect(rows.filter((r) => r.c === a.id).every((r) => r.business === "polar" && r.people === "none")).toBe(true);
    expect(rows.filter((r) => r.c === b.id).every((r) => r.business === "homestory" && r.people === "unknown")).toBe(true);
  });

  it("a photo from the bot is saved with peopleState \"none\", no consent rows, no consent or format buttons", async () => {
    tg.reset();
    await addPhoto("n1", 70);
    await send(photo("n1", { caption: "Без согласий" }));
    const m = (await materials()).find((x) => x.note === "Без согласий")!;
    expect(m).toBeTruthy();
    expect(m.peopleState).toBe("none");
    expect(m.rights).toBe("own");
    expect(m.aiAllowed).toBe(false);
    expect(await D().select().from(S().materialConsents)).toHaveLength(0);
    // the batch prompt has no keyboard at all: nothing to tap for consent
    expect(tg.sent.every((x) => !x.keyboard?.flat().some((b) => /^pb:/.test(b.callback_data ?? "") || /согласны/i.test(b.text)))).toBe(true);
    // an old consent button still in a chat does nothing
    const [c] = await D().select().from(S().materialCollections);
    await press(`pb:pk:${c.id}`);
    expect(await D().select().from(S().materialConsents)).toHaveLength(0);
  });

  it("a forward is third_party with the source as the author; a forwarded or tagged text is a text material", async () => {
    await addPhoto("f1", 40);
    await send(photo("f1", { forward_origin: { type: "channel", chat: { title: "Канал про лёд" } } }));
    const f = (await materials()).find((m) => m.authorLabel === "Канал про лёд")!;
    expect(f.rights).toBe("third_party");
    expect(f.authorKind).toBe("external");
    await bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: CHAT }, text: "#материал Идея: холод как привычка" } } as never);
    const t = (await materials()).find((m) => m.kind === "text")!;
    expect(t.body).toBe("Идея: холод как привычка");
    expect(t.rights).toBe("own");
  });

  it("HEIC with no decoder at all is refused with a hint; after the fix «retry» brings the same file into the pool", async () => {
    const heic = await import("@/lib/pool/heic");
    const fetch = await import("@/lib/pool/tg-fetch");
    const { readFileSync } = await import("node:fs");
    heic.setHeicConverters([]); heic.setHeicWasm(false);
    let id: string;
    try {
      tg.addFile("h1", readFileSync("tests/fixtures/heic/iphone.heic"), { unique: "Uh1", path: "documents/h1.heic" });
      const before = (await materials()).length;
      await send({ update_id: ++upd, message: { message_id: ++upd, chat: { id: CHAT }, date: 1_760_000_100, document: { file_id: "h1", file_unique_id: "Uh1", file_size: 2600, mime_type: "image/heic", file_name: "IMG_1.HEIC" } } } as never);
      expect((await materials()).length).toBe(before);
      const [sf] = await D().select().from(S().materialSourceFiles).where(eq(S().materialSourceFiles.externalId, "Uh1"));
      expect(sf.state).toBe("failed");
      expect(sf.skipReason).toMatch(/HEIC/);
      expect(tg.sent.map((m) => m.text).join("\n")).toMatch(/HEIC/);
      id = sf.id;
    } finally { heic.setHeicConverters(undefined); heic.setHeicWasm(true); }
    // no system decoder still: the WebAssembly one opens it
    heic.setHeicConverters([]);
    try {
      expect(await fetch.retryFailedSources({ chatId: String(CHAT) })).toBe(1);
      expect(await fetch.processSourceFile(id)).toBe("live");
      const [sf] = await D().select().from(S().materialSourceFiles).where(eq(S().materialSourceFiles.id, id));
      expect(sf.state).toBe("live");
      expect(sf.skipReason).toBeNull();
    } finally { heic.setHeicConverters(undefined); }
  });

  it("a file over the limit is skipped with a clear message (cloud API: 20 MB)", async () => {
    await send({ update_id: ++upd, message: { message_id: ++upd, chat: { id: CHAT }, video: { file_id: "big", file_unique_id: "Ubig", file_size: 300 * 1024 * 1024, mime_type: "video/mp4" } } } as never);
    const [sf] = await D().select().from(S().materialSourceFiles).where(eq(S().materialSourceFiles.externalId, "Ubig"));
    expect(["skipped", "queued"]).toContain(sf.state);
    if (sf.state === "skipped") expect(sf.skipReason).toMatch(/20 МБ/);
  });

  it("an unlinked stranger cannot press the batch buttons", async () => {
    const [c] = await D().select().from(S().materialCollections);
    await bot.handleUpdate({ update_id: ++upd, callback_query: { id: "x", data: `pb:bp:${c.id}`, from: { id: 31337 }, message: { chat: { id: 31337, type: "private" }, message_id: 1 } } } as never);
    expect(tg.answers.at(-1)).toBe("Эта кнопка вам недоступна. Откройте панель или попросите владельца открыть доступ.");
  });
});
