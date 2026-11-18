/** M1-7: own Bot API server (`--local`). TELEGRAM_API_BASE_URL switches every call; limits 20 MB → 2 GB; client bots stay on the cloud. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeTelegram } from "./pool-helpers";

useTestEnv();
const enqueue = vi.fn(async (..._a: unknown[]) => "job");
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch" }, enqueue: (...a: unknown[]) => enqueue(...a), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let T: typeof import("@/lib/telegram");
let envm: typeof import("@/lib/env");
let dbm: typeof import("@/lib/db");
const calls: string[] = [];
const base = process.env.TELEGRAM_API_BASE_URL;
const useLocal = (on: boolean) => {
  if (on) process.env.TELEGRAM_API_BASE_URL = "http://bot-api.railway.internal:8081"; else delete process.env.TELEGRAM_API_BASE_URL;
  envm.resetEnvCache();
};

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  envm = await import("@/lib/env");
  T = await import("@/lib/telegram");
});
afterAll(() => { if (base) process.env.TELEGRAM_API_BASE_URL = base; else delete process.env.TELEGRAM_API_BASE_URL; envm.resetEnvCache(); });
beforeEach(() => { calls.length = 0; enqueue.mockClear(); });

describe("API base", () => {
  it("cloud by default: api.telegram.org, 20 MB", () => {
    useLocal(false);
    expect(T.apiBase()).toBe("https://api.telegram.org");
    expect(T.localApi()).toBe(false);
    expect(T.maxDownloadBytes()).toBe(20 * 1024 * 1024);
  });
  it("own server: every method goes to TELEGRAM_API_BASE_URL, limit 2 GB (trailing slash tolerated)", async () => {
    useLocal(true);
    process.env.TELEGRAM_API_BASE_URL = "http://bot-api.railway.internal:8081/";
    envm.resetEnvCache();
    expect(T.apiBase()).toBe("http://bot-api.railway.internal:8081");
    expect(T.localApi()).toBe(true);
    expect(T.maxDownloadBytes()).toBe(2000 * 1024 * 1024);
    T.setTelegramFetch((async (u: RequestInfo | URL) => { calls.push(String(u)); return new Response(JSON.stringify({ ok: true, result: true })); }) as typeof fetch);
    await T.sendText(1, "hi");
    await T.logOut();
    await T.setWebhook("https://x/hook", "s");
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.startsWith("http://bot-api.railway.internal:8081/bot123:TEST/"))).toBe(true);
    expect(calls.map((c) => c.split("/").pop())).toEqual(["sendMessage", "logOut", "setWebhook"]);
  });
  it("the client bots of the CRM do not use the own server (they keep the cloud)", async () => {
    useLocal(true);
    const src = (await import("node:fs")).readFileSync("src/lib/crm/channels.ts", "utf8");
    expect(src).not.toMatch(/TELEGRAM_API_BASE_URL|apiBase\(|from "\.\.\/telegram"/);
    expect(src).toMatch(/api\.telegram\.org/);
  });
});

describe("limits in the bot", () => {
  async function run(sizeMb: number) {
    const tg = fakeTelegram();
    T.setTelegramFetch(tg.fetch);
    const bot = await import("@/lib/bot");
    await dbm.db().insert(dbm.schema.users).values({ email: `u${Math.random()}@l`, name: "Глеб", role: "owner", job: "owner" as never, passwordHash: "x", telegramChatId: "777" }).onConflictDoNothing();
    await bot.handleUpdate({ update_id: Math.floor(Math.random() * 1e9), message: { message_id: Math.floor(Math.random() * 1e9), chat: { id: 777 }, date: 1_760_000_000,
      video: { file_id: `v${sizeMb}${Math.random()}`, file_unique_id: `Uv${sizeMb}${Math.random()}`, file_size: sizeMb * 1024 * 1024, mime_type: "video/mp4" } } } as never);
    return tg;
  }
  it("cloud: a 300 MB video is refused with the reason and a way out", async () => {
    useLocal(false);
    const tg = await run(300);
    expect(tg.sent.map((m) => m.text).join("\n")).toMatch(/20 МБ/);
    expect(enqueue.mock.calls.some((c) => c[0] === "tg-fetch" && (c[1] as { sourceFileId?: string }).sourceFileId)).toBe(false);
  });
  it("own server: the same video is accepted and queued for the worker (not read in the webhook)", async () => {
    useLocal(true);
    await run(300);
    expect(enqueue.mock.calls.some((c) => c[0] === "tg-fetch" && (c[1] as { sourceFileId?: string }).sourceFileId)).toBe(true);
  });
  it("own server: over 2 GB is still refused, with the real limit named", async () => {
    useLocal(true);
    const tg = await run(2100);
    // refused at once (no download, nothing queued), the chat is told the real limit
    const rows = await dbm.db().select().from(dbm.schema.materialSourceFiles);
    const big = rows.find((r) => (r.size ?? 0) > 2000 * 1024 * 1024)!;
    expect(big.state).toBe("skipped");
    expect(big.skipReason).toMatch(/2 ГБ/);
    expect(tg.sent.map((m) => m.text).join("\n")).toMatch(/2 ГБ/);
  });
  it("the help text follows the mode (no «видео больше 20 МБ через сайт» on the own server)", async () => {
    const tg = fakeTelegram(); T.setTelegramFetch(tg.fetch);
    const bot = await import("@/lib/bot");
    useLocal(true);
    await bot.handleUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 777 }, text: "/start" } } as never);
    expect(tg.sent.at(-1)!.text).toContain("2 ГБ");
    useLocal(false);
    await bot.handleUpdate({ update_id: 2, message: { message_id: 2, chat: { id: 777 }, text: "/start" } } as never);
    expect(tg.sent.at(-1)!.text).toContain("20 МБ");
  });
});
