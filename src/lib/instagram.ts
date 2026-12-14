import { eq } from "drizzle-orm";
import { env } from "./env";
import { db, schema } from "./db";
import { decrypt, encrypt } from "./crypto";

/**
 * Instagram Graph API client (content publishing + insights).
 * Supports both "Instagram API with Instagram Login" (graph.instagram.com)
 * and "with Facebook Login" (graph.facebook.com). Flow for every media type:
 * create container → poll status_code until FINISHED → media_publish.
 * Notes (Meta docs, 2026): images must be JPEG; stories video 3–60 s;
 * reels 3 s–15 min; carousels ≤10 children; stickers (link/poll) are not
 * available via API; ~50–100 API posts per 24 h.
 */

export type IgConn = { igUserId: string; token: string; mode: "instagram" | "facebook" };

export class IgError extends Error {
  constructor(message: string, public code?: number, public subcode?: number, public transient = false, public status = 0) {
    super(message);
  }
}

export async function getConnection(): Promise<IgConn | null> {
  const [row] = await db().select().from(schema.igAccount).where(eq(schema.igAccount.id, 1));
  if (row) return { igUserId: row.igUserId, token: decrypt(row.accessTokenEnc), mode: row.loginMode === "facebook" ? "facebook" : "instagram" };
  const e = env();
  if (e.IG_USER_ID && e.IG_ACCESS_TOKEN) return { igUserId: e.IG_USER_ID, token: e.IG_ACCESS_TOKEN, mode: e.IG_LOGIN_MODE };
  return null;
}

export async function saveConnection(c: IgConn & { username?: string; expiresAt?: Date | null }) {
  const values = {
    id: 1, igUserId: c.igUserId, username: c.username ?? null, accessTokenEnc: encrypt(c.token),
    tokenExpiresAt: c.expiresAt ?? null, loginMode: c.mode, updatedAt: new Date(),
  };
  const { username, ...rest } = values;
  // Token refresh passes no username — keep the stored one instead of nulling it.
  await db().insert(schema.igAccount).values(values).onConflictDoUpdate({ target: schema.igAccount.id, set: c.username === undefined ? rest : { ...rest, username } });
}

function base(mode: IgConn["mode"]) {
  return `https://graph.${mode === "instagram" ? "instagram" : "facebook"}.com/${env().META_GRAPH_VERSION}`;
}

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...a) => fetch(...a);
/** Tests inject a fake fetch. */
export function setFetch(f: FetchLike) { fetchImpl = f; }

export async function graph<T = Record<string, unknown>>(
  conn: IgConn, method: "GET" | "POST", path: string, params: Record<string, string | number | boolean | undefined> = {}, opts: { timeoutMs?: number } = {},
): Promise<T> {
  const url = new URL(`${base(conn.mode)}/${path.replace(/^\//, "")}`);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, access_token: conn.token })) {
    if (v === undefined) continue;
    if (method === "GET") url.searchParams.set(k, String(v)); else body.set(k, String(v));
  }
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
  const res = await fetchImpl(url, method === "POST" ? { method, body, signal } : { method, signal });
  const data = (await res.json().catch(() => ({}))) as { error?: { message: string; code?: number; error_subcode?: number; is_transient?: boolean } } & T;
  if (!res.ok || data.error) {
    const e = data.error;
    throw new IgError(e?.message ?? `Instagram API HTTP ${res.status}`, e?.code, e?.error_subcode, Boolean(e?.is_transient) || res.status >= 500 || e?.code === 4 || e?.code === 17, res.status);
  }
  return data;
}

export type MediaSpec =
  | { kind: "image"; url: string; story?: boolean; carouselItem?: boolean; /** Instagram `alt_text` of a feed image (SA meta-carousel-publisher). */ altText?: string }
  | { kind: "video"; url: string; story?: boolean; carouselItem?: boolean; reel?: boolean; coverUrl?: string; shareToFeed?: boolean;
      /** Instagram Audio API: `audio_configuration` of a Reel, a ready JSON string (`content/publish/meta-audio.ts`). */
      audioConfiguration?: string };

/** Meta container error codes / subcodes → plain Russian (what to do, not a code dump). */
const CONTAINER_ERRORS: Record<number, string> = {
  2207026: "Instagram не принял формат видео. Нужен MP4 (H.264, звук AAC).",
  2207003: "Instagram не смог скачать файл: адрес недоступен или ответил слишком медленно.",
  2207052: "Instagram не смог скачать файл: адрес недоступен.",
  9004: "Instagram не смог скачать файл: адрес недоступен.",
  2207020: "Время обработки файла истекло. Создайте публикацию заново.",
  2207001: "Instagram не смог обработать файл (сбой на его стороне). Попробуйте позже.",
  2207004: "Картинка слишком большая для Instagram.",
  2207005: "Instagram не принял формат картинки. Нужен JPEG.",
  2207009: "Пропорции файла не подходят для Instagram.",
  2207010: "Подпись слишком длинная для Instagram.",
  2207023: "Instagram не распознал тип файла.",
  2207032: "Instagram не смог создать публикацию. Попробуйте позже.",
  2207050: "Instagram ограничил аккаунт: публикация сейчас невозможна.",
  2207057: "Видео для Reels не подходит по длине или размеру.",
};
export function containerErrorText(...codes: (number | string | null | undefined)[]): string | null {
  for (const c of codes) { const n = Number(c); if (CONTAINER_ERRORS[n]) return CONTAINER_ERRORS[n]; }
  return null;
}
/** The numbers of a container status text («… error code 2207026 …»). */
const codesIn = (text: string) => (text.match(/\b(?:2207\d{3}|9004)\b/g) ?? []).map(Number);

export async function createContainer(conn: IgConn, spec: MediaSpec, caption?: string): Promise<string> {
  const p: Record<string, string | boolean | undefined> = {};
  if (spec.kind === "image") {
    p.image_url = spec.url;
    if (spec.story) p.media_type = "STORIES";
    const alt = spec.altText?.replace(/\s+/gu, " ").trim();
    if (alt && !spec.story) p.alt_text = alt.slice(0, 1000);
  } else {
    p.video_url = spec.url;
    p.media_type = spec.story ? "STORIES" : spec.carouselItem ? "VIDEO" : "REELS";
    if (!spec.story && !spec.carouselItem) {
      if (spec.coverUrl) p.cover_url = spec.coverUrl;
      p.share_to_feed = spec.shareToFeed ?? true;
      if (spec.reel && spec.audioConfiguration) p.audio_configuration = spec.audioConfiguration;
    }
  }
  if (spec.carouselItem) p.is_carousel_item = true;
  if (caption && !spec.carouselItem && !spec.story) p.caption = caption;
  try {
    const r = await graph<{ id: string }>(conn, "POST", `${conn.igUserId}/media`, p);
    return r.id;
  } catch (e) {
    if (e instanceof IgError) {
      const t = containerErrorText(e.subcode, e.code);
      if (t) throw new IgError(t, e.code, e.subcode, e.transient, e.status);
    }
    throw e;
  }
}

export async function createCarousel(conn: IgConn, children: string[], caption: string) {
  const r = await graph<{ id: string }>(conn, "POST", `${conn.igUserId}/media`, {
    media_type: "CAROUSEL", children: children.join(","), caption,
  });
  return r.id;
}

export async function waitForContainer(conn: IgConn, id: string, opts: { timeoutMs?: number; intervalMs?: number } = {}) {
  const timeout = opts.timeoutMs ?? 10 * 60_000;
  const interval = opts.intervalMs ?? 5_000;
  const started = Date.now();
  for (;;) {
    const r = await graph<{ status_code?: string; status?: string }>(conn, "GET", id, { fields: "status_code,status" });
    const s = r.status_code;
    if (s === "FINISHED" || s === "PUBLISHED") return;
    if (s === "EXPIRED") throw new IgError(containerErrorText(2207020)!, undefined, 2207020);
    if (s === "ERROR") {
      const found = codesIn(r.status ?? "");
      const t = containerErrorText(...found);
      throw new IgError(t ?? `Instagram не смог обработать файл${r.status ? `: ${r.status}` : "."}`, undefined, found[0]);
    }
    if (Date.now() - started > timeout) throw new IgError(`Контейнер ${id}: истекло время обработки`, undefined, undefined, true);
    await new Promise((res) => setTimeout(res, interval));
  }
}

export async function publishContainer(conn: IgConn, creationId: string) {
  const r = await graph<{ id: string }>(conn, "POST", `${conn.igUserId}/media_publish`, { creation_id: creationId });
  return r.id;
}

export async function getPermalink(conn: IgConn, mediaId: string) {
  const r = await graph<{ permalink?: string }>(conn, "GET", mediaId, { fields: "permalink" });
  return r.permalink ?? null;
}

export async function publishingQuota(conn: IgConn) {
  const r = await graph<{ data: { quota_usage: number; config?: { quota_total: number } }[] }>(
    conn, "GET", `${conn.igUserId}/content_publishing_limit`, { fields: "quota_usage,config" },
  );
  const d = r.data?.[0];
  return { used: d?.quota_usage ?? 0, total: d?.config?.quota_total ?? 50 };
}

/** Long-lived token refresh (Instagram Login). Token must be ≥24 h old. */
export async function refreshLongLivedToken(conn: IgConn) {
  if (conn.mode !== "instagram") return null;
  const url = new URL("https://graph.instagram.com/refresh_access_token");
  url.searchParams.set("grant_type", "ig_refresh_token");
  url.searchParams.set("access_token", conn.token);
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
  const data = (await res.json()) as { access_token?: string; expires_in?: number; error?: { message: string } };
  if (!res.ok || !data.access_token) throw new IgError(data.error?.message ?? "Не удалось обновить токен");
  return { token: data.access_token, expiresAt: new Date(Date.now() + (data.expires_in ?? 5_184_000) * 1000) };
}

// ------------------------------------------------------------- insights

export type MediaItem = { id: string; media_type: string; media_product_type?: string; permalink?: string; timestamp?: string; like_count?: number; comments_count?: number; caption?: string; thumbnail_url?: string };

export async function listRecentMedia(conn: IgConn, limit = 30) {
  const r = await graph<{ data: MediaItem[] }>(conn, "GET", `${conn.igUserId}/media`, {
    fields: "id,media_type,media_product_type,permalink,timestamp,like_count,comments_count,caption,thumbnail_url", limit,
  });
  return r.data ?? [];
}

/** The token is dead (expired, revoked, password changed): code 190 / 102 or one of the OAuthException subcodes. Never swallowed by insights. */
export function isAuthError(e: unknown): boolean {
  if (!(e instanceof IgError)) return false;
  if (e.code === 190 || e.code === 102) return true;
  if (e.subcode !== undefined && [458, 459, 460, 463, 467].includes(e.subcode)) return true;
  return /OAuthException|access token/i.test(e.message);
}

/**
 * Current (post-2025) metric set: views/reach/saved/shares/total_interactions. Every error is thrown: the caller tells an auth
 * error (the connection is broken) from a per-media one (fresh media, stories with few viewers: skipped and counted).
 */
export async function mediaInsights(conn: IgConn, mediaId: string) {
  const metrics = ["views", "reach", "saved", "shares", "total_interactions"];
  const r = await graph<{ data: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }>(
    conn, "GET", `${mediaId}/insights`, { metric: metrics.join(",") },
  );
  const out: Record<string, number> = {};
  for (const m of r.data ?? []) out[m.name] = m.total_value?.value ?? m.values?.[0]?.value ?? 0;
  return out;
}

/** Facebook Page post counters. `conn.igUserId` is the Page id, the token a Page token. Metrics are tried newest set first (Meta renamed them in 2025). */
export type FbPostInsights = { impressions: number | null; reach: number | null; reactions: number; comments: number; shares: number; permalink: string | null; createdAt: string | null; raw: Record<string, unknown> };
const FB_METRIC_SETS = [["post_media_view", "post_total_media_view_unique"], ["post_impressions", "post_impressions_unique"]];

export async function facebookPostInsights(conn: IgConn, postId: string): Promise<FbPostInsights> {
  const p = await graph<{ created_time?: string; permalink_url?: string; shares?: { count?: number }; reactions?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } }>(
    conn, "GET", postId, { fields: "created_time,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)" },
  );
  let metrics: Record<string, number> = {};
  for (const set of FB_METRIC_SETS) {
    try {
      const r = await graph<{ data: { name: string; values?: { value: number }[] }[] }>(conn, "GET", `${postId}/insights`, { metric: set.join(",") });
      for (const m of r.data ?? []) metrics[m.name] = Number(m.values?.[0]?.value ?? 0) || 0;
      break;
    } catch (e) {
      if (!(e instanceof IgError) || isAuthError(e)) throw e;
      metrics = {};
      if (e.code !== 100) break; // 100: this metric set is not valid for the post / version, try the next; anything else (no read_insights): counters only
    }
  }
  const has = (k: string) => k in metrics;
  return {
    impressions: has("post_media_view") ? metrics.post_media_view : has("post_impressions") ? metrics.post_impressions : null,
    reach: has("post_total_media_view_unique") ? metrics.post_total_media_view_unique : has("post_impressions_unique") ? metrics.post_impressions_unique : null,
    reactions: p.reactions?.summary?.total_count ?? 0, comments: p.comments?.summary?.total_count ?? 0, shares: p.shares?.count ?? 0,
    permalink: p.permalink_url ?? null, createdAt: p.created_time ?? null, raw: { ...metrics },
  };
}

export async function accountInsights(conn: IgConn, since: Date, until: Date) {
  const r = await graph<{ data: { name: string; total_value?: { value: number } }[] }>(conn, "GET", `${conn.igUserId}/insights`, {
    metric: "reach,views,profile_links_taps",
    metric_type: "total_value",
    period: "day",
    since: Math.floor(since.getTime() / 1000),
    until: Math.floor(until.getTime() / 1000),
  });
  const out: Record<string, number> = {};
  for (const m of r.data ?? []) out[m.name] = m.total_value?.value ?? 0;
  const prof = await graph<{ followers_count?: number; username?: string }>(conn, "GET", conn.igUserId, { fields: "followers_count,username" });
  return { ...out, followers: prof.followers_count ?? null, username: prof.username } as Record<string, number | undefined> & { followers: number | null; username?: string };
}
