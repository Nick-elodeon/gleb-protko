/**
 * M1-7 / 13: how the worker gets a file from the own Bot API server. Shared directory (docker-compose) and the internal file service of the
 * `bot-api` container (Railway: the volume belongs to one service). The original is deleted ONLY after a confirmed storage write.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { useTestEnv, resetDb } from "./setup-db";
import { jpegSeed } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const TOKEN = "123:TEST";
const SERVICE_TOKEN = "s3cret-token-for-tests";
let root: string;
let T: typeof import("@/lib/telegram");
let envm: typeof import("@/lib/env");
let dbm: typeof import("@/lib/db");
let server: import("node:http").Server;
let url: string;
const exists = (p: string) => stat(p).then(() => true, () => false);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  root = await mkdtemp(path.join(tmpdir(), "gp-botapi-"));
  process.env.BOT_API_DIR = root;
  process.env.FILE_SERVICE_TOKEN = SERVICE_TOKEN;
  envm = await import("@/lib/env");
  T = await import("@/lib/telegram");
  const mod = await import(/* @vite-ignore */ pathToFileURL(path.resolve("docker/bot-api/files.mjs")).href + `?t=${Date.now()}`);
  server = mod.server;
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server?.close(); await rm(root, { recursive: true, force: true }); delete process.env.TELEGRAM_API_BASE_URL; delete process.env.TELEGRAM_LOCAL_FILES_DIR; delete process.env.TELEGRAM_FILE_SERVICE_URL; envm.resetEnvCache(); });
beforeEach(() => {
  for (const k of ["TELEGRAM_LOCAL_FILES_DIR", "TELEGRAM_FILE_SERVICE_URL", "TELEGRAM_FILE_SERVICE_TOKEN"]) delete process.env[k];
  process.env.TELEGRAM_API_BASE_URL = "http://bot-api:8081";
  envm.resetEnvCache();
});

async function place(rel: string, data: Buffer) {
  const full = path.join(root, TOKEN, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data);
  return full;
}
/** The own server's getFile answers with an absolute path on ITS disk; everything else goes to the real fetch (the file service). */
function tgFetch(remote: string, size: number) {
  T.setTelegramFetch((async (u: RequestInfo | URL, init?: RequestInit) => {
    const s = String(u);
    if (s.endsWith("/getFile")) return new Response(JSON.stringify({ ok: true, result: { file_id: "F", file_unique_id: "UF", file_path: remote, file_size: size } }));
    return fetch(u, init);
  }) as typeof fetch);
}

describe("path mapping", () => {
  it("maps the server's absolute path into the shared directory and refuses to leave it", () => {
    expect(T.mapLocalPath(`/var/lib/telegram-bot-api/${TOKEN}/videos/file_1.mp4`, "/mnt/botapi", TOKEN)).toBe(`/mnt/botapi/${TOKEN}/videos/file_1.mp4`);
    expect(T.mapLocalPath("videos/file_1.mp4", "/mnt/botapi", TOKEN)).toBe(`/mnt/botapi/${TOKEN}/videos/file_1.mp4`);
    expect(() => T.mapLocalPath(`/var/lib/telegram-bot-api/${TOKEN}/../../etc/passwd`, "/mnt/botapi", TOKEN)).toThrow(/вне каталога/);
  });
});

describe("shared directory", () => {
  it("copies with sha256 and size, release() deletes the original, cleanup() the temporary copy", async () => {
    const data = Buffer.from("video bytes ".repeat(5000));
    const full = await place("videos/file_1.mp4", data);
    process.env.TELEGRAM_LOCAL_FILES_DIR = root; envm.resetEnvCache();
    tgFetch(`/var/lib/telegram-bot-api/${TOKEN}/videos/file_1.mp4`, data.length);
    const f = await T.fetchTelegramFile("F");
    expect(f.size).toBe(data.length);
    expect(f.sha256).toBe(createHash("sha256").update(data).digest("hex"));
    expect(f.path).not.toBe(full);
    expect((await readFile(f.path)).equals(data)).toBe(true);
    expect(await exists(full)).toBe(true); // not deleted by fetching
    expect(await f.release()).toBe(true);
    expect(await exists(full)).toBe(false);
    await f.cleanup();
    expect(await exists(f.path)).toBe(false);
  });
  it("the real size is enforced while streaming, not only the announced file_size", async () => {
    await place("videos/file_2.mp4", Buffer.alloc(3000));
    process.env.TELEGRAM_LOCAL_FILES_DIR = root; envm.resetEnvCache();
    tgFetch(`/var/lib/telegram-bot-api/${TOKEN}/videos/file_2.mp4`, 10);
    await expect(T.fetchTelegramFile("F", { maxBytes: 1000 })).rejects.toThrow(/больше допустимого/);
  });
  it("neither a directory nor a service configured → a clear error", async () => {
    tgFetch(`/var/lib/telegram-bot-api/${TOKEN}/videos/x.mp4`, 10);
    await expect(T.fetchTelegramFile("F")).rejects.toThrow(/TELEGRAM_LOCAL_FILES_DIR/);
  });
});

describe("file service in the bot-api container", () => {
  it("needs the bearer token; GET streams, bad paths are refused, /health reports the volume", async () => {
    const data = Buffer.from("x".repeat(100_000));
    const full = await place("videos/svc.mp4", data);
    expect((await fetch(`${url}/files?path=${encodeURIComponent(full)}`)).status).toBe(401);
    expect((await fetch(`${url}/files?path=${encodeURIComponent(full)}`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const ok = await fetch(`${url}/files?path=${encodeURIComponent(full)}`, { headers: { authorization: `Bearer ${SERVICE_TOKEN}` } });
    expect(ok.status).toBe(200);
    expect(Buffer.from(await ok.arrayBuffer()).equals(data)).toBe(true);
    const h = { headers: { authorization: `Bearer ${SERVICE_TOKEN}` } };
    expect((await fetch(`${url}/files?path=${encodeURIComponent("/etc/passwd")}`, h)).status).toBe(400);
    expect((await fetch(`${url}/files?path=${encodeURIComponent(path.join(root, "..", "x"))}`, h)).status).toBe(400);
    expect((await fetch(`${url}/files?path=${encodeURIComponent(path.join(path.dirname(full), "nope.bin"))}`, h)).status).toBe(404);
    expect((await fetch(`${url}/files?path=${encodeURIComponent(path.join(root, "nope.bin"))}`, h)).status).toBe(400); // M1 review: only <token>/<file dir>/<file>
    const health = await (await fetch(`${url}/health`, h)).json();
    expect(health).toMatchObject({ ok: true });
    expect(health.usedPct).toBeGreaterThanOrEqual(0);
    expect(health.total).toBeGreaterThan(0);
  });

  it("the worker reads and deletes the file over the service (no shared disk)", async () => {
    const data = Buffer.from("service bytes ".repeat(2000));
    const full = await place("videos/svc2.mp4", data);
    process.env.TELEGRAM_FILE_SERVICE_URL = url; process.env.TELEGRAM_FILE_SERVICE_TOKEN = SERVICE_TOKEN; envm.resetEnvCache();
    tgFetch(full, data.length);
    const f = await T.fetchTelegramFile("F");
    expect(f.sha256).toBe(createHash("sha256").update(data).digest("hex"));
    expect(await exists(full)).toBe(true);
    expect(await f.release()).toBe(true);
    expect(await exists(full)).toBe(false);
    await f.cleanup();
  });

  it("a wrong service token fails the fetch (nothing is deleted)", async () => {
    const full = await place("videos/svc3.mp4", Buffer.from("keep me"));
    process.env.TELEGRAM_FILE_SERVICE_URL = url; process.env.TELEGRAM_FILE_SERVICE_TOKEN = "bad"; envm.resetEnvCache();
    tgFetch(full, 7);
    await expect(T.fetchTelegramFile("F")).rejects.toThrow(/Файловая служба/);
    expect(await exists(full)).toBe(true);
  });
});

describe("delete the source only after a confirmed storage write", () => {
  async function run(kind: "ok" | "heic-no-decoder") {
    const data = kind === "ok" ? await jpegSeed(501) : (await import("node:fs")).readFileSync("tests/fixtures/heic/iphone.heic");
    const rel = kind === "ok" ? "photos/ok.jpg" : "documents/h.heic";
    const full = await place(rel, data);
    process.env.TELEGRAM_FILE_SERVICE_URL = url; process.env.TELEGRAM_FILE_SERVICE_TOKEN = SERVICE_TOKEN; envm.resetEnvCache();
    tgFetch(full, data.length);
    const [sf] = await dbm.db().insert(dbm.schema.materialSourceFiles).values({
      sourceKind: "telegram", externalId: `UF-${kind}-${Math.random()}`, fileId: "F", name: kind === "ok" ? "p.jpg" : "IMG.HEIC", mime: kind === "ok" ? "image/jpeg" : "image/heic", size: data.length,
      chatId: "777", meta: { mime: kind === "ok" ? "image/jpeg" : "image/heic", name: kind === "ok" ? "p.jpg" : "IMG.HEIC" },
    }).returning();
    const { processSourceFile } = await import("@/lib/pool/tg-fetch");
    return { full, result: await processSourceFile(sf.id) };
  }
  it("success: the material is stored and verified, then the original on the server is gone", async () => {
    const { full, result } = await run("ok");
    expect(result).toBe("live");
    expect(await exists(full)).toBe(false);
  });
  it("failure to process: the original STAYS on the server, so nothing is lost", async () => {
    const heic = await import("@/lib/pool/heic");
    heic.setHeicConverters([]);
    try {
      const { full, result } = await run("heic-no-decoder");
      expect(result).toBe("failed");
      expect(await exists(full)).toBe(true);
    } finally { heic.setHeicConverters(undefined); }
  });
});
