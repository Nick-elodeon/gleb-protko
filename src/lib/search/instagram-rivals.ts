/**
 * Competitors' best recent Instagram posts through the official `business_discovery` field (port of Social Assist
 * `trends/instagram-competitors.ts`). Read with the business's OWN connected Instagram professional account (Facebook Login, permission
 * `instagram_basic`); only public business/creator accounts can be read, and Meta may require App Review (advanced access) for other
 * accounts: then the status is «no_permission» and nothing else is tried. Captions are third-party text: shortened, shown as plain text,
 * never stored in the database and never sent to a model. Results live in memory for 6 hours. HomeStory reads with the HomeStory account,
 * Polar with Polar's: never across brands.
 */
import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { graphBase, metaCall, MetaApiError } from "@/lib/integrations/http";
import { activeConnectionFor, tokenOf } from "@/lib/content/publish/connections";
import { getBrand } from "@/lib/posts";

export type RivalPost = { handle: string; permalink: string; caption: string; type: string; at: string; likes: number; comments: number; lift: number };
export type RivalStatus = "ok" | "not_found" | "no_permission" | "unavailable";
export type InstagramRivals = { connected: boolean; reason: string | null; handles: string[]; statuses: Record<string, RivalStatus>; posts: RivalPost[] };

const TTL = 6 * 60 * 60_000, RETRY_TTL = 10 * 60_000;
const cache = new Map<string, { at: number; posts: RivalPost[]; status: RivalStatus }>();
let pausedUntil = 0;
export const resetInstagramRivalsCache = () => { cache.clear(); pausedUntil = 0; };
const FIELDS = "username,followers_count,media.limit(30){id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count}";

export const normalizeHandle = (h: string) => h.trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/^@/, "").replace(/[/?#].*$/, "").toLowerCase();
const HANDLE = /^[a-z0-9._]{1,30}$/;

/** Posts of the last 30 days that did better than the account's own median (likes + comments). */
export function winners(body: unknown, handle: string, now: number): RivalPost[] {
  const media = ((body as { business_discovery?: { media?: { data?: unknown[] } } } | null)?.business_discovery?.media?.data ?? []) as Record<string, unknown>[];
  const rows = media.map((m) => ({ permalink: String(m.permalink ?? ""), caption: String(m.caption ?? "").replace(/\s+/g, " ").slice(0, 140), type: String(m.media_product_type ?? m.media_type ?? ""), at: String(m.timestamp ?? ""), likes: Number(m.like_count ?? 0) || 0, comments: Number(m.comments_count ?? 0) || 0 }))
    .filter((m) => /^https:\/\/(www\.)?instagram\.com\//.test(m.permalink) && Number.isFinite(Date.parse(m.at)));
  if (!rows.length) return [];
  const eng = rows.map((r) => r.likes + r.comments).sort((a, b) => a - b);
  const mid = eng.length >> 1;
  const median = Math.max(1, eng.length % 2 ? eng[mid] : (eng[mid - 1] + eng[mid]) / 2);
  return rows.filter((r) => now - Date.parse(r.at) <= 30 * 86_400_000).map((r) => ({ handle, ...r, lift: Math.round(((r.likes + r.comments) / median) * 10) / 10 })).filter((r) => r.lift >= 1.5).sort((a, b) => b.lift - a.lift).slice(0, 3);
}

/** Handles the business watches: «Конкуренты» (Instagram pages) + the brand kit list. */
export async function rivalHandles(business: Business): Promise<string[]> {
  const pages = await db().select({ h: schema.competitorPages.handle }).from(schema.competitorPages).where(and(eq(schema.competitorPages.business, business), eq(schema.competitorPages.platform, "instagram")));
  const kit = (await getBrand(business)).competitors ?? [];
  return [...new Set([...pages.map((p) => p.h), ...kit].map(normalizeHandle).filter((h) => HANDLE.test(h)))].slice(0, 10);
}

export async function instagramRivals(business: Business, o: { now?: number } = {}): Promise<InstagramRivals> {
  const now = o.now ?? Date.now();
  const handles = await rivalHandles(business);
  const conn = await activeConnectionFor(business, "instagram").catch(() => null);
  if (!conn) return { connected: false, reason: "Instagram этого бренда не подключён (Контент → Очередь → Подключения).", handles, statuses: {}, posts: [] };
  if (!conn.scopes.includes("instagram_basic")) return { connected: false, reason: "Чтение чужих аккаунтов работает только при подключении через Facebook (разрешение instagram_basic).", handles, statuses: {}, posts: [] };
  if (!handles.length) return { connected: true, reason: null, handles, statuses: {}, posts: [] };
  let token: string;
  try { token = tokenOf(conn); } catch { return { connected: false, reason: "Ключ доступа Instagram не читается: подключите аккаунт заново.", handles, statuses: {}, posts: [] }; }
  const secret = env().META_APP_SECRET;
  const proof = secret ? createHmac("sha256", secret).update(token).digest("hex") : undefined;
  const statuses: Record<string, RivalStatus> = {}, posts: RivalPost[] = [];
  for (const h of handles) {
    const key = `${business}:${h}`, hit = cache.get(key);
    if (hit && now - hit.at < (hit.status === "unavailable" ? RETRY_TTL : TTL)) { statuses[h] = hit.status; posts.push(...hit.posts); continue; }
    if (now < pausedUntil) { statuses[h] = "unavailable"; continue; }
    let status: RivalStatus = "unavailable", found: RivalPost[] = [];
    try {
      const body = await metaCall(graphBase("facebook"), "GET", conn.externalId, { fields: `business_discovery.username(${h}){${FIELDS}}`, ...(proof ? { appsecret_proof: proof } : {}) }, token);
      found = winners(body, h, now); status = "ok";
    } catch (e) {
      if (e instanceof MetaApiError) {
        if (e.code === 110 || e.subcode === 2207013) status = "not_found";
        else if (e.code === 10 || e.code === 200) { statuses[h] = "no_permission"; cache.set(key, { at: now, posts: [], status: "no_permission" }); for (const rest of handles) statuses[rest] ??= "no_permission"; break; }
        else if ([4, 17, 32].includes(e.code ?? 0)) pausedUntil = now + RETRY_TTL;
      }
    }
    cache.set(key, { at: now, posts: found, status });
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    statuses[h] = status; posts.push(...found);
  }
  return { connected: true, reason: null, handles, statuses, posts: posts.sort((a, b) => b.lift - a.lift).slice(0, 12) };
}
