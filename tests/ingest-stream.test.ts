/**
 * M1-7 / 13 P1-10: a 1 GB video goes through `ingestMaterial` as a FILE: no Buffer of the whole video, memory growth under 200 MB,
 * stored object verified (size + SHA-256). Local driver (stream copy) and S3 (multipart, per-part checksum, fake client).
 * Size: GP_STREAM_TEST_MB (default 1024). The file is a real mp4 plus a trailing `free` box of zeros (valid ISO-BMFF, ffprobe reads it).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const MB = Number(process.env.GP_STREAM_TEST_MB ?? 1024);
let dir: string, file: string, sha: string, size: number;
let dbm: typeof import("@/lib/db");
let envm: typeof import("@/lib/env");

async function buildVideo(target: string, mb: number) {
  const base = path.join(dir, "base.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x568:r=25:d=3", "-f", "lavfi", "-i", "sine=f=440:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", base]);
  const head = await readFile(base);
  const pad = mb * 1024 * 1024 - head.length - 8;
  const out = createWriteStream(target);
  const w = (b: Buffer) => new Promise<void>((res, rej) => out.write(b, (e) => (e ? rej(e) : res())));
  await w(head);
  const hdr = Buffer.alloc(8); hdr.writeUInt32BE(pad + 8, 0); hdr.write("free", 4, "latin1");
  await w(hdr);
  const chunk = Buffer.alloc(8 * 1024 * 1024);
  for (let left = pad; left > 0; left -= chunk.length) await w(left >= chunk.length ? chunk : chunk.subarray(0, left));
  await new Promise<void>((r) => out.end(r));
}
async function sha256File(p: string) {
  const h = createHash("sha256");
  for await (const c of createReadStream(p)) h.update(c as Buffer);
  return h.digest("hex");
}
/** Peak RSS growth while `fn` runs (sampled). */
async function peakGrowth<T>(fn: () => Promise<T>): Promise<{ value: T; growthMb: number }> {
  global.gc?.();
  const base = process.memoryUsage().rss;
  let peak = base;
  const t = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  try { const value = await fn(); peak = Math.max(peak, process.memoryUsage().rss); return { value, growthMb: (peak - base) / 1048576 }; } finally { clearInterval(t); }
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  envm = await import("@/lib/env");
  dir = await mkdtemp(path.join(tmpdir(), "gp-stream-"));
  file = path.join(dir, "big.mp4");
  await buildVideo(file, MB);
  size = (await stat(file)).size;
  sha = await sha256File(file);
}, 300_000);
afterAll(async () => { await rm(dir, { recursive: true, force: true }); process.env.STORAGE_DRIVER = "local"; envm.resetEnvCache(); (await import("@/lib/storage")).setS3ClientForTests(null); await dbm.closeDb(); });

describe(`a ${MB} MB video`, () => {
  it("local driver: stored and verified, memory growth < 200 MB, poster made, nothing left half-way", async () => {
    const { ingestMaterial } = await import("@/lib/pool/ingest");
    const { growthMb, value } = await peakGrowth(() => ingestMaterial({
      externalId: `big-${Date.now()}`, filePath: file, sha256: sha, size, mime: "video/mp4", name: "big.mp4", userId: null,
    }));
    expect(value.status).toBe("created");
    if (value.status !== "created") return;
    expect(value.kind).toBe("video");
    expect(value.verified).toBe(true);
    expect(value.bytes).toBe(size);
    expect(value.durationSec).toBeGreaterThan(2);
    expect(growthMb).toBeLessThan(200);
    const { verifyObject } = await import("@/lib/storage");
    expect(await verifyObject(value.key, { bytes: size, sha256: sha })).toBe(true);
    expect(await verifyObject(value.key, { bytes: size, sha256: "0".repeat(64) })).toBe(false);
    const [a] = await dbm.db().select().from(dbm.schema.assets);
    expect(a.sha256).toBe(sha);
    expect(a.thumbKey).toBeTruthy();
    // the same file again is a duplicate, not a second gigabyte
    const again = await ingestMaterial({ externalId: `other-${Date.now()}`, filePath: file, sha256: sha, size, mime: "video/mp4", name: "big.mp4" });
    expect(again.status).toBe("duplicate");
    const { deleteObject } = await import("@/lib/storage");
    await deleteObject(value.key);
  }, 300_000);

  it("S3: multipart with a checksum per part, aborted on failure; memory growth < 200 MB", async () => {
    const S = await import("@/lib/storage");
    const sent: { name: string; parts?: number; n?: number; sum?: string }[] = [];
    const sums = new Map<number, string>();
    let completed = false, aborted = false, failAt = 0;
    S.setS3ClientForTests({
      async send(cmd: unknown) {
        const name = (cmd as { constructor: { name: string } }).constructor.name;
        const input = (cmd as { input: Record<string, unknown> }).input;
        if (name === "CreateMultipartUploadCommand") return { UploadId: "U1" };
        if (name === "UploadPartCommand") {
          const body = input.Body as Buffer;
          const sum = createHash("sha256").update(body).digest("base64");
          if (sum !== input.ChecksumSHA256) throw new Error("part checksum mismatch");
          const n = input.PartNumber as number;
          if (failAt && n === failAt) throw new Error("S3 down");
          sums.set(n, sum); sent.push({ name, n });
          return { ETag: `"e${n}"` };
        }
        if (name === "CompleteMultipartUploadCommand") { completed = true; return {}; }
        if (name === "AbortMultipartUploadCommand") { aborted = true; return {}; }
        throw new Error(`unexpected ${name}`);
      },
    });
    process.env.STORAGE_DRIVER = "s3"; process.env.S3_BUCKET = "b"; envm.resetEnvCache();
    const { growthMb } = await peakGrowth(() => S.putObjectFile("pool/2026/11/x.mp4", file, "video/mp4", { sha256: sha }));
    expect(completed).toBe(true);
    expect(sent.length).toBe(Math.ceil(size / S.S3_PART_BYTES));
    expect(growthMb).toBeLessThan(200);
    // failure in the middle → abort, nothing left
    completed = false; sent.length = 0; failAt = 3;
    await expect(S.putObjectFile("pool/2026/11/y.mp4", file, "video/mp4")).rejects.toThrow(/S3 down/);
    expect(aborted).toBe(true);
    expect(completed).toBe(false);
    process.env.STORAGE_DRIVER = "local"; envm.resetEnvCache(); S.setS3ClientForTests(null);
  }, 300_000);
});
