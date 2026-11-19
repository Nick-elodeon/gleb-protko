/* One-off: exports the last posts of the connected Instagram accounts (captions, metrics, images) for style analysis.
   Tokens are decrypted in-process and never printed. Output: /tmp/ig-export/<business>/ */
import { mkdirSync, writeFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { env } from "@/lib/env";

const V = env().META_GRAPH_VERSION || "v21.0";
async function g(path: string, token: string) {
  const u = new URL(`https://graph.facebook.com/${V}/${path}`);
  u.searchParams.set("access_token", token);
  const r = await fetch(u); const j = await r.json() as Record<string, unknown>;
  if (!r.ok) throw new Error(`${r.status} ${JSON.stringify((j as { error?: { message?: string } }).error?.message ?? "")}`);
  return j;
}
async function dl(url: string, file: string) {
  try { const r = await fetch(url); if (r.ok) writeFileSync(file, Buffer.from(await r.arrayBuffer())); } catch { /* skip */ }
}
async function main() {
  const S = schema.socialConnections;
  const rows = await db().select().from(S).where(and(eq(S.channel, "instagram"), eq(S.status, "active")));
  for (const c of rows) {
    if (!c.tokenCipher) continue;
    const token = decrypt(c.tokenCipher);
    const dir = `/tmp/ig-export/${c.business}`; mkdirSync(dir, { recursive: true });
    const fields = "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count,children{media_type,media_url,thumbnail_url}";
    const out: unknown[] = []; let next: string | null = `${c.externalId}/media?fields=${encodeURIComponent(fields)}&limit=50`;
    while (next && out.length < 60) {
      const j = await g(next, token) as { data: Record<string, unknown>[]; paging?: { cursors?: { after?: string }; next?: string } };
      out.push(...j.data);
      next = j.paging?.next && j.paging.cursors?.after ? `${c.externalId}/media?fields=${encodeURIComponent(fields)}&limit=50&after=${j.paging.cursors.after}` : null;
    }
    let prof: unknown = null;
    try { prof = await g(`${c.externalId}?fields=username,name,biography,followers_count,media_count,website`, token); } catch (e) { prof = { error: String(e) }; }
    writeFileSync(`${dir}/posts.json`, JSON.stringify({ username: c.username, profile: prof, posts: out }, null, 1));
    let i = 0;
    for (const p of out as { id: string; media_type: string; media_url?: string; thumbnail_url?: string; children?: { data: { media_type: string; media_url?: string; thumbnail_url?: string }[] } }[]) {
      i++; if (i > 40) break;
      const main = p.media_type === "VIDEO" ? p.thumbnail_url : p.media_url;
      if (main) await dl(main, `${dir}/${String(i).padStart(2, "0")}_${p.id}_0.jpg`);
      if (p.media_type === "CAROUSEL_ALBUM") (p.children?.data ?? []).slice(0, 8).forEach((ch, k) => { const u = ch.media_type === "VIDEO" ? ch.thumbnail_url : ch.media_url; if (u && k > 0) void dl(u, `${dir}/${String(i).padStart(2, "0")}_${p.id}_${k}.jpg`); });
      if (p.media_type === "VIDEO" && i <= 12 && p.media_url) await dl(p.media_url, `${dir}/${String(i).padStart(2, "0")}_${p.id}.mp4`);
    }
    console.log(`${c.business} @${c.username}: ${out.length} posts`);
  }
  await new Promise((r) => setTimeout(r, 5000));
  process.exit(0);
}
main().catch((e) => { console.error(String(e)); process.exit(1); });
