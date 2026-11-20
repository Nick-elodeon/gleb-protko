/** 13 P2-15: two shoots in a row do not merge; the keyboard belongs to the batch (media_group_id / message), not to the chat session. */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeTelegram, jpegSeed } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let bot: typeof import("@/lib/bot");
const tg = fakeTelegram();
const D = () => dbm.db();
const S = () => dbm.schema;
let upd = 100;
const CHAT = 777;
const send = (fileId: string, extra: Record<string, unknown> = {}) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: CHAT }, date: Math.floor(Date.now() / 1000), photo: [{ file_id: fileId, file_unique_id: `U${fileId}`, file_size: 5000 }], ...extra } } as never);
const press = (data: string) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: CHAT }, message: { chat: { id: CHAT, type: "private" }, message_id: 1 } } } as never);
const cols = () => D().select().from(S().materialCollections);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  bot = await import("@/lib/bot");
  (await import("@/lib/telegram")).setTelegramFetch(tg.fetch);
  await D().insert(S().users).values({ email: "gleb@local", name: "Глеб", role: "owner", job: "owner" as never, passwordHash: "x", telegramChatId: String(CHAT) });
});
beforeEach(() => tg.reset());

describe("batches", () => {
  it("two albums sent back to back are two shoots; late items of album 1 still join album 1", async () => {
    for (let i = 0; i < 6; i++) tg.addFile(`x${i}`, await jpegSeed(100 + i));
    await send("x0", { media_group_id: "A" });
    await send("x1", { media_group_id: "A" });
    await send("x2", { media_group_id: "B" });
    await send("x3", { media_group_id: "A" }); // a late item of the first album
    await send("x4", { media_group_id: "B" });
    const c = await cols();
    const a = c.find((x) => x.sourceRef?.endsWith(":mg:A"))!, b = c.find((x) => x.sourceRef?.endsWith(":mg:B"))!;
    const items = await D().select().from(S().materialCollectionItems);
    expect(items.filter((i) => i.collectionId === a.id)).toHaveLength(3);
    expect(items.filter((i) => i.collectionId === b.id)).toHaveLength(2);
  });

  it("single photos within 60 s are one burst; after 60 s of silence a new shoot starts", async () => {
    await D().delete(S().materialCollectionItems);
    for (let i = 0; i < 3; i++) tg.addFile(`s${i}`, await jpegSeed(200 + i));
    await send("s0"); await send("s1");
    const burst = (await cols()).filter((x) => x.sourceRef?.includes(":win:"));
    expect(burst).toHaveLength(1);
    await D().update(S().materialCollections).set({ lastItemAt: new Date(Date.now() - 61_000) }).where(eq(S().materialCollections.id, burst[0].id));
    await send("s2");
    expect((await cols()).filter((x) => x.sourceRef?.includes(":win:"))).toHaveLength(2);
  });

  it("answers of an old batch keyboard land on THAT batch even after a newer batch started", async () => {
    const c = await cols();
    const a = c.find((x) => x.sourceRef?.endsWith(":mg:A"))!, b = c.find((x) => x.sourceRef?.endsWith(":mg:B"))!;
    await send("x5", { media_group_id: "C" }); // a newer batch is now the latest
    await press(`pb:bp:${a.id}`);
    const after = await cols();
    expect(after.find((x) => x.id === a.id)!.business).toBe("polar");
    expect(after.find((x) => x.id === b.id)!.business).toBeNull();
    expect(after.find((x) => x.sourceRef?.endsWith(":mg:C"))!.business).toBeNull();
  });

  it("parallel album items: one prompt, no lost items (atomic append)", async () => {
    tg.reset();
    for (let i = 0; i < 8; i++) tg.addFile(`p${i}`, await jpegSeed(300 + i));
    await Promise.all(Array.from({ length: 8 }, (_, i) => send(`p${i}`, { media_group_id: "PAR" })));
    const col = (await cols()).find((x) => x.sourceRef?.endsWith(":mg:PAR"))!;
    expect(await D().select().from(S().materialCollectionItems).where(eq(S().materialCollectionItems.collectionId, col.id))).toHaveLength(8);
    // Бот только собирает (решение владельца 20.11): одна подсказка без кнопок формата.
    expect(tg.sent.filter((m) => m.html.startsWith("Получил ✅"))).toHaveLength(1);
    const [s] = await D().select().from(S().telegramSessions).where(eq(S().telegramSessions.chatId, String(CHAT)));
    expect(new Set(s.pendingAssetIds).size).toBe(s.pendingAssetIds.length);
  });
});
