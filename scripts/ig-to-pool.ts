/**
 * One-off import (owner request 30.11): the brand's own PUBLISHED Instagram photos (single images, carousel slides) and the
 * latest Reels videos go into the material pool, so carousels and montages can reuse them. Token stays in memory, never printed.
 * Usage (worker container): npx tsx --tsconfig tsconfig.worker.json scripts/ig-to-pool.ts homestory polar
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as ig from "@/lib/instagram";
import { activeConnectionFor, tokenOf } from "@/lib/content/publish/connections";
import { safeFetch } from "@/lib/safe-fetch";
import { ingestMaterial } from "@/lib/pool/ingest";
import type { Business } from "@/lib/db/schema";

type Child = { id: string; media_type: string; media_url?: string };
type Media = { id: string; media_type: string; media_product_type?: string; media_url?: string; permalink?: string; timestamp?: string; like_count?: number; comments_count?: number; children?: { data?: Child[] } };
const FIELDS = "id,media_type,media_product_type,media_url,permalink,timestamp,like_count,comments_count,children{id,media_type,media_url}";
const MAX_VIDEOS = Number(process.env.MAX_VIDEOS ?? 10);

async function run(business: Business) {
  const row = await activeConnectionFor(business, "instagram");
  if (!row) { console.log(business, "no instagram connection"); return; }
  const conn: ig.IgConn = { igUserId: row.externalId, token: tokenOf(row), mode: "facebook" };
  const media = (await ig.graph<{ data?: Media[] }>(conn, "GET", `${row.externalId}/media`, { fields: FIELDS, limit: 50 })).data ?? [];
  const dir = await mkdtemp(path.join(os.tmpdir(), "ig-pool-"));
  const counts = { created: 0, duplicate: 0, failed: 0, photos: 0, videos: 0 };
  let videos = 0;
  try {
    for (const m of media) {
      const items: Array<{ id: string; url: string; video: boolean }> = [];
      if (m.media_type === "IMAGE" && m.media_url) items.push({ id: m.id, url: m.media_url, video: false });
      else if (m.media_type === "CAROUSEL_ALBUM") for (const c of m.children?.data ?? []) { if (c.media_url) items.push({ id: c.id, url: c.media_url, video: c.media_type === "VIDEO" }); }
      else if (m.media_type === "VIDEO" && m.media_url && videos < MAX_VIDEOS) { items.push({ id: m.id, url: m.media_url, video: true }); videos++; }
      const day = m.timestamp ? m.timestamp.slice(0, 10) : "";
      for (const [k, it] of items.entries()) {
        try {
          const r = await safeFetch(it.url, { accept: it.video ? /^video\//u : /^image\//u, maxBytes: it.video ? 150 * 1024 * 1024 : 15 * 1024 * 1024, timeoutMs: 120_000 });
          if (!r.ok) { counts.failed++; continue; }
          const ext = it.video ? "mp4" : "jpg";
          const file = path.join(dir, `${it.id}.${ext}`);
          await writeFile(file, r.body);
          const res = await ingestMaterial({
            source: "web", filePath: file, sha256: createHash("sha256").update(r.body).digest("hex"), size: r.body.length,
            mime: it.video ? "video/mp4" : "image/jpeg", name: `instagram-${day}-${m.id}-${k + 1}.${ext}`, business,
            capturedAtFallback: m.timestamp ? new Date(m.timestamp) : null,
            note: `Из Instagram (опубликовано ${day}, ${m.media_product_type === "REELS" ? "Reels" : m.media_type === "CAROUSEL_ALBUM" ? `карусель, слайд ${k + 1}` : "фото"}, ♥ ${m.like_count ?? 0}) ${m.permalink ?? ""}`.trim(),
            rights: "own", authorKind: "owner",
          });
          if (res.status === "created") { counts.created++; if (it.video) counts.videos++; else counts.photos++; } else counts.duplicate++;
          await rm(file, { force: true });
        } catch (e) { counts.failed++; console.log(business, "item failed", (e as Error).message.slice(0, 120)); }
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
  console.log(business, JSON.stringify({ media: media.length, ...counts }));
}

void (async () => {
  const list = process.argv.slice(2) as Business[];
  for (const b of list.length ? list : (["homestory", "polar"] as Business[])) await run(b);
  process.exit(0);
})().catch((e) => { console.log("failed", (e as Error).message.slice(0, 200)); process.exit(1); });
