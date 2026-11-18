// File service of the own Bot API server (M1-7). Internal network only (never exposed): GET/DELETE a file by its path + a health check.
//   GET    /files?path=<abs path from getFile>   → streams the file (Content-Length, Accept-Ranges not needed)
//   DELETE /files?path=…                         → removes it (the worker calls this only after the storage write is confirmed)
//   GET    /health                               → { ok, used, total, free, usedPct, files }  (used by the volume alert at 80 %)
// Auth: `Authorization: Bearer $FILE_SERVICE_TOKEN` for /files; /health needs it too. Paths are confined to BOT_API_DIR.
import http from "node:http";
import { createReadStream } from "node:fs";
import { stat, unlink, statfs, readdir } from "node:fs/promises";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";

const ROOT = path.resolve(process.env.BOT_API_DIR || "/var/lib/telegram-bot-api");
const TOKEN = process.env.FILE_SERVICE_TOKEN || "";
const PORT = Number(process.env.FILE_SERVICE_PORT || 8082);

const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const authed = (req) => {
  const got = Buffer.from((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(TOKEN);
  return want.length > 0 && got.length === want.length && timingSafeEqual(got, want);
};
/** Directories where telegram-bot-api keeps downloaded files (`<root>/<token>/<dir>/<file>`). Anything else — `td.binlog` with the
 *  bot's auth keys, the database of the server, another token's root — is never served or deleted (M1 review). */
export const FILE_DIRS = new Set(["photos", "videos", "documents", "voice", "video_notes", "animations", "music", "thumbnails", "stickers", "temp"]);
export const confine = (p) => {
  const full = path.resolve(p.startsWith("/") ? p : path.join(ROOT, p));
  if (!(full === ROOT || full.startsWith(ROOT + path.sep))) return null;
  const parts = path.relative(ROOT, full).split(path.sep);
  if (parts.length < 3 || !FILE_DIRS.has(parts[parts.length - 2]) || /\.binlog$/i.test(full)) return null;
  return full;
};
async function countFiles(dir, depth = 0) {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) { if (depth < 4) n += await countFiles(path.join(dir, e.name), depth + 1); } else n++;
  }
  return n;
}

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://x");
    if (!authed(req)) return send(res, 401, { ok: false, error: "unauthorized" });
    if (url.pathname === "/health") {
      const s = await statfs(ROOT);
      const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
      return send(res, 200, { ok: true, total, free, used: total - free, usedPct: total ? Math.round(((total - free) / total) * 1000) / 10 : 0, files: await countFiles(ROOT) });
    }
    if (url.pathname !== "/files") return send(res, 404, { ok: false });
    const full = confine(url.searchParams.get("path") || "");
    if (!full || full === ROOT) return send(res, 400, { ok: false, error: "bad path" });
    if (req.method === "GET") {
      const st = await stat(full).catch(() => null);
      if (!st?.isFile()) return send(res, 404, { ok: false, error: "not found" });
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": st.size });
      return createReadStream(full).on("error", () => res.destroy()).pipe(res);
    }
    if (req.method === "DELETE") {
      await unlink(full).catch((e) => { if (e.code !== "ENOENT") throw e; });
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { ok: false });
  } catch (e) {
    return send(res, 500, { ok: false, error: String(e?.message || e) });
  }
});

if (import.meta.url === `file://${process.argv[1]}`) server.listen(PORT, "::", () => console.log(`[files] listening on :${PORT}, root ${ROOT}`));
