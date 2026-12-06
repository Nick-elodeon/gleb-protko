import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "./db";
import { findOrCreateContact } from "./crm/service";
import { recomputeContactStats } from "./crm/stats";
import { env } from "./env";
import { hashPersonal } from "./crypto";
import { redactError } from "./integrations/redact";
import { activeCredential } from "./integrations/credentials";
import * as ig from "./instagram";
import { getSetting } from "./settings";
import { altegioCall, setAltegioFetch } from "./altegio/client";
import { altegioCreds } from "./altegio/creds";

let fetchImpl: typeof fetch = (...a) => fetch(...a);
/** Tests: one fake fetch for Meta and Altegio (Altegio goes through `altegio/client`). */
export function setSyncFetch(f: typeof fetch) { fetchImpl = f; setAltegioFetch(f as never); }

const day = (d: Date) => formatInTimeZone(d, env().TZ_BUSINESS, "yyyy-MM-dd");

// ------------------------------------------------------------------ Instagram insights

type Biz = "polar" | "homestory";
type Ctx = { conn: ig.IgConn; business: Biz | null; connectionId: string | null };
type Counts = { media: number; stories: number; facebook: number; skipped: number };

/** Remote id → panel post, from the deliveries (every channel) and the legacy `posts.ig_media_ids`. */
async function postsByRemoteId(business: Biz | null) {
  const map = new Map<string, string>();
  const posts = await db().select({ id: schema.posts.id, ids: schema.posts.igMediaIds, business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.status, "published"));
  for (const p of posts) if (!business || p.business === business) for (const m of p.ids ?? []) map.set(m, p.id);
  const dl = await db().select({ postId: schema.publicationDeliveries.postId, ids: schema.publicationDeliveries.remoteIds, business: schema.publicationDeliveries.business })
    .from(schema.publicationDeliveries).where(eq(schema.publicationDeliveries.status, "published"));
  for (const d of dl) if (!business || d.business === business) for (const m of d.ids ?? []) map.set(m, d.postId);
  return map;
}

async function upsertInsight(row: typeof schema.mediaInsights.$inferInsert, onSkip?: Partial<typeof schema.mediaInsights.$inferInsert>) {
  await db().insert(schema.mediaInsights).values(row).onConflictDoUpdate({ target: schema.mediaInsights.igMediaId, set: onSkip ?? row });
}

/** One Instagram account: recent media + our fresh stories + the account's day. Throws only for an auth error (the caller marks the connection broken). */
async function syncIgAccount(c: Ctx, c2: Counts) {
  const { conn, business, connectionId } = c;
  const media = await ig.listRecentMedia(conn, 40);
  const byRemote = await postsByRemoteId(business);
  const tag = { business, connectionId, channel: "instagram" };

  for (const m of media) {
    const base = { ...tag, igMediaId: m.id, postId: byRemote.get(m.id) ?? null, mediaType: m.media_product_type ?? m.media_type, permalink: m.permalink ?? null, caption: m.caption?.slice(0, 2200) ?? null, thumbnailUrl: m.thumbnail_url && /^https:\/\//u.test(m.thumbnail_url) ? m.thumbnail_url.slice(0, 2000) : null, postedAt: m.timestamp ? new Date(m.timestamp) : null, likes: m.like_count ?? 0, comments: m.comments_count ?? 0 };
    try {
      const ins = await ig.mediaInsights(conn, m.id);
      await upsertInsight({ ...base, views: ins.views ?? 0, reach: ins.reach ?? 0, saves: ins.saved ?? 0, shares: ins.shares ?? 0, interactions: ins.total_interactions ?? 0, raw: ins, fetchedAt: new Date() });
      c2.media++;
    } catch (e) {
      if (ig.isAuthError(e) || !(e instanceof ig.IgError)) throw e;
      // fresh media / a story with few viewers: keep the counters of the list, never zero the views we already have
      c2.skipped++;
      await upsertInsight({ ...base, fetchedAt: new Date() }, { business, connectionId, channel: "instagram", likes: base.likes, comments: base.comments, permalink: base.permalink, postedAt: base.postedAt, ...(base.postId ? { postId: base.postId } : {}) });
    }
  }

  // Stories are not in /media after 24 h: fetch the insights of our published story ids directly.
  const since = new Date(Date.now() - 2 * 86_400_000);
  const storyIds = new Map<string, { postId: string; at: Date | null }>();
  const stories = await db().select({ id: schema.posts.id, ids: schema.posts.igMediaIds, at: schema.posts.publishedAt, business: schema.posts.business }).from(schema.posts)
    .where(and(eq(schema.posts.format, "story"), eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, since)));
  for (const s of stories) if (!business || s.business === business) for (const id of s.ids ?? []) storyIds.set(id, { postId: s.id, at: s.at });
  const dl = await db().select({ postId: schema.publicationDeliveries.postId, ids: schema.publicationDeliveries.remoteIds, at: schema.publicationDeliveries.finishedAt })
    .from(schema.publicationDeliveries).where(and(
      eq(schema.publicationDeliveries.channel, "instagram"), eq(schema.publicationDeliveries.format, "story"), eq(schema.publicationDeliveries.status, "published"),
      gte(schema.publicationDeliveries.finishedAt, since), business ? eq(schema.publicationDeliveries.business, business) : undefined,
      connectionId ? eq(schema.publicationDeliveries.connectionId, connectionId) : undefined));
  for (const d of dl) for (const id of d.ids ?? []) storyIds.set(id, { postId: d.postId, at: d.at });
  for (const [id, s] of storyIds) {
    try {
      const ins = await ig.mediaInsights(conn, id);
      if (!Object.keys(ins).length) continue;
      await upsertInsight({ ...tag, igMediaId: id, postId: s.postId, mediaType: "STORY", permalink: null, postedAt: s.at, views: ins.views ?? 0, reach: ins.reach ?? 0, likes: 0, comments: 0, saves: 0, shares: ins.shares ?? 0, interactions: ins.total_interactions ?? 0, raw: ins, fetchedAt: new Date() });
      c2.stories++;
    } catch (e) {
      if (ig.isAuthError(e) || !(e instanceof ig.IgError)) throw e;
      c2.skipped++;
    }
  }

  const y = new Date(Date.now() - 86_400_000);
  let acc: Awaited<ReturnType<typeof ig.accountInsights>> | null = null;
  try { acc = await ig.accountInsights(conn, new Date(y.getTime() - 86_400_000), y); } catch (e) { if (ig.isAuthError(e) || !(e instanceof ig.IgError)) throw e; }
  if (acc) {
    const r = { day: day(y), business, connectionId, followers: acc.followers ?? null, reach: acc.reach ?? null, views: acc.views ?? null, profileLinksTaps: acc.profile_links_taps ?? null, raw: acc as Record<string, unknown> };
    await db().insert(schema.accountDaily).values(r).onConflictDoUpdate({ target: [schema.accountDaily.business, schema.accountDaily.day], set: r });
  }
}

/** Facebook Page posts the panel published (deliveries, channel facebook, last 60 days): reactions / comments / shares and, where the Graph API allows, impressions and reach. */
async function syncFbPage(c: Ctx, c2: Counts) {
  const { conn, business, connectionId } = c;
  const since = new Date(Date.now() - 60 * 86_400_000);
  const D = schema.publicationDeliveries;
  const dl = await db().select({ postId: D.postId, ids: D.remoteIds }).from(D).where(and(
    eq(D.channel, "facebook"), eq(D.status, "published"), gte(D.finishedAt, since), business ? eq(D.business, business) : undefined, connectionId ? eq(D.connectionId, connectionId) : undefined));
  for (const d of dl) {
    for (const id of d.ids ?? []) {
      try {
        const f = await ig.facebookPostInsights(conn, id);
        await upsertInsight({
          igMediaId: id, business, connectionId, channel: "facebook", postId: d.postId, mediaType: "FACEBOOK_POST", permalink: f.permalink, postedAt: f.createdAt ? new Date(f.createdAt) : null,
          views: f.impressions ?? 0, reach: f.reach ?? 0, likes: f.reactions, comments: f.comments, saves: 0, shares: f.shares, interactions: f.reactions + f.comments + f.shares,
          raw: { ...f.raw, impressionsKnown: f.impressions !== null }, fetchedAt: new Date(),
        });
        c2.facebook++;
      } catch (e) {
        if (ig.isAuthError(e) || !(e instanceof ig.IgError)) throw e;
        c2.skipped++;
      }
    }
  }
}

export type InsightsSyncResult = {
  skipped?: string; media: number; stories: number; facebook: number; skippedItems: number; linked: number;
  connections: { id: string | null; business: Biz | null; channel: string; ok: boolean; error?: string }[];
};

/**
 * Insights of every connected account (`social_connections`, active + usable token) per brand: Instagram media/stories/account day and
 * Facebook Page posts of our deliveries. The legacy `ig_account` / env key is used only when no Instagram connection exists. An auth
 * error marks that connection `broken` and the rest go on; other per-media errors are skipped and counted.
 */
export async function syncInstagramInsights(): Promise<InsightsSyncResult> {
  const { connectionState, usable, authOf, markConnectionBroken, legacyInstagram } = await import("./content/publish/connections");
  const rows = await db().select().from(schema.socialConnections)
    .where(and(eq(schema.socialConnections.status, "active"), inArray(schema.socialConnections.channel, ["instagram", "facebook"])));
  const counts: Counts = { media: 0, stories: 0, facebook: 0, skipped: 0 };
  const out: InsightsSyncResult["connections"] = [];
  const hasIg = rows.some((r) => r.channel === "instagram");

  const run = async (r: (typeof rows)[number]) => {
    const rec = { id: r.id as string | null, business: r.business as Biz | null, channel: r.channel, ok: false } as InsightsSyncResult["connections"][number];
    out.push(rec);
    if (!usable(connectionState(r))) { rec.error = "connection not usable"; return; }
    let auth;
    try { auth = authOf(r); } catch (e) { rec.error = "token unreadable"; await markConnectionBroken(r.id, e instanceof Error ? e.message : "token unreadable"); return; }
    const c: Ctx = { conn: { igUserId: auth.externalId, token: auth.token, mode: "facebook" }, business: r.business, connectionId: r.id };
    try {
      if (r.channel === "instagram") await syncIgAccount(c, counts); else await syncFbPage(c, counts);
      rec.ok = true;
    } catch (e) {
      const msg = redactError(e, [auth.token]).message;
      rec.error = msg.slice(0, 200);
      if (ig.isAuthError(e)) await markConnectionBroken(r.id, msg);
      else console.error(`[sync] insights ${r.channel} ${r.business}:`, msg);
    }
  };
  for (const r of rows) await run(r);

  if (!hasIg) {
    const legacy = await ig.getConnection().catch(() => null);
    if (legacy) {
      const business = (await legacyInstagram().catch(() => null))?.business ?? null;
      const rec = { id: null, business, channel: "instagram", ok: false } as InsightsSyncResult["connections"][number];
      out.push(rec);
      try { await syncIgAccount({ conn: legacy, business, connectionId: null }, counts); rec.ok = true; }
      catch (e) { rec.error = redactError(e, [legacy.token]).message.slice(0, 200); }
    }
  }
  if (!out.length) return { skipped: "instagram not connected", media: 0, stories: 0, facebook: 0, skippedItems: 0, linked: 0, connections: [] };
  const linked = await linkInsightsToPosts();
  return { media: counts.media, stories: counts.stories, facebook: counts.facebook, skippedItems: counts.skipped, linked, connections: out };
}

// ------------------------------------------------------------------ Meta Ads

type AdRow = {
  campaign_id: string; campaign_name: string; date_start: string; spend?: string; impressions?: string; reach?: string;
  clicks?: string; actions?: { action_type: string; value: string }[];
};

const LEAD_TYPES = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "onsite_web_lead"];
const MSG_TYPES = ["onsite_conversion.messaging_conversation_started_7d"];

export function countActions(actions: AdRow["actions"], types: string[]) {
  if (!actions) return 0;
  // Meta reports the same lead under several action types — take the max, not the sum.
  return Math.max(0, ...actions.filter((a) => types.includes(a.action_type)).map((a) => Number(a.value) || 0));
}

export async function syncMetaAds(days = 30) {
  // M1-2: once the cabinet is connected through «Подключения» (integration_credentials) the new sync owns the data; the old env sync stops
  // and `ad_insights_daily` stays frozen (read only through the view).
  if (await activeCredential("meta_ads")) return { skipped: "meta ads connected via integrations (ads-sync-meta)" };
  const e = env();
  const token = e.META_ADS_ACCESS_TOKEN ?? e.IG_ACCESS_TOKEN;
  const accounts = ([["polar", e.META_ADS_ACCOUNT_ID], ["homestory", e.META_ADS_ACCOUNT_ID_HOMESTORY]] as const).filter(([, id]) => id);
  if (!accounts.length || !token) return { skipped: "meta ads not configured" };
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  let n = 0;
  for (const [business, id] of accounts) {
    const acct = id!.startsWith("act_") ? id! : `act_${id}`;
    let url: string | null = `https://graph.facebook.com/${e.META_GRAPH_VERSION}/${acct}/insights?` + new URLSearchParams({
      level: "campaign", time_increment: "1",
      time_range: JSON.stringify({ since: day(since), until: day(until) }),
      fields: "campaign_id,campaign_name,spend,impressions,reach,clicks,actions",
      limit: "500", access_token: token,
    });
    while (url) {
      // M0-2: the token travels in the URL (Graph API) — every error is scrubbed before it reaches a log or a column.
      let data: { data?: AdRow[]; paging?: { next?: string }; error?: { message: string } };
      try {
        const res = await fetchImpl(url);
        data = (await res.json()) as typeof data;
        if (!res.ok || data.error) throw new Error(`${data.error?.message ?? res.status}`);
      } catch (err) {
        throw redactError(err, [token], "Meta Ads: ");
      }
      for (const r of data.data ?? []) {
        const row = {
          id: `${r.date_start}:${r.campaign_id}`, day: r.date_start, campaignId: r.campaign_id, campaignName: r.campaign_name, business,
          spend: r.spend ?? "0", impressions: Number(r.impressions ?? 0), reach: Number(r.reach ?? 0), clicks: Number(r.clicks ?? 0),
          leads: countActions(r.actions, LEAD_TYPES), messages: countActions(r.actions, MSG_TYPES), raw: r as unknown as Record<string, unknown>,
        };
        await db().insert(schema.adInsightsDaily).values(row).onConflictDoUpdate({ target: schema.adInsightsDaily.id, set: row });
        n++;
      }
      url = data.paging?.next ?? null;
    }
  }
  return { rows: n };
}

// ------------------------------------------------------------------ Altegio bookings

type AltegioRecord = {
  id: number; datetime: string; create_date?: string; deleted?: boolean; attendance?: number; visit_attendance?: number;
  services?: { id?: number; title: string; cost?: number; cost_to_pay?: number; amount?: number; discount?: number }[]; staff?: { name?: string };
  visit_id?: number; resource_instance_ids?: number[]; seance_length?: number; length?: number;
  client?: { id?: number; name?: string; phone?: string; email?: string; visits?: number; success_visits_count?: number } | null;
  paid_full?: number; source?: string; comment?: string;
  // M6-2 (`08` §3.4): kept in `bookings.raw` for attribution (from_url may carry the page) and ordering of webhooks
  from_url?: string; custom_fields?: Record<string, unknown>; prepaid?: number; last_change_date?: string; created_user_id?: number;
};
export type { AltegioRecord };

/**
 * One Altegio record → `bookings` (+ the CRM contact). Shared by the 30-minute sync, the weekly 90-day reconcile and the `record`
 * webhook. Webhooks may arrive out of order and a retry may carry newer data: a record whose `last_change_date` is OLDER than the stored
 * one is ignored (returns false). Only Altegio-owned columns are written.
 */
export type UpsertRecordOpts = {
  /** The historic import (0029): the row is marked `raw.historic` (sticky) — the conversion scan and the lead linking skip it. */
  historic?: boolean;
  /** Schedule resource keys that exist (`polar.resources`); a record's `resource_instance_ids` maps to `alt_<id>` only when it is here. */
  resourceKeys?: Set<string>;
  /** The import recomputes contact stats in batches. */
  skipStats?: boolean;
};

export async function upsertAltegioRecord(r: AltegioRecord, opts: UpsertRecordOpts = {}): Promise<boolean> {
  const id = String(r.id);
  const [cur] = await db().select({ raw: schema.bookings.raw }).from(schema.bookings).where(eq(schema.bookings.id, id));
  const historic = opts.historic === true || cur?.raw?.historic === true;
  const resourceKeys = opts.resourceKeys ?? new Set((await getSetting("polar.resources")).map((x) => x.key));
  const resourceKey = (r.resource_instance_ids ?? []).map((x) => `alt_${x}`).find((k) => resourceKeys.has(k)) ?? null;
  const incoming = r.last_change_date ? Date.parse(r.last_change_date) : NaN;
  const stored = typeof cur?.raw?.last_change_date === "string" ? Date.parse(cur.raw.last_change_date as string) : NaN;
  if (Number.isFinite(incoming) && Number.isFinite(stored) && incoming < stored) return false;
  const clientKey = r.client?.phone || (r.client?.id ? String(r.client.id) : "");
  const amount = (r.services ?? []).reduce((s, x) => s + Number(x.cost_to_pay ?? x.cost ?? 0), 0);
  const visits = r.client?.success_visits_count ?? r.client?.visits;
  const row = {
    id, startsAt: new Date(r.datetime), createdAtSource: r.create_date ? new Date(r.create_date) : null,
    serviceTitle: (r.services ?? []).map((s) => s.title).join(", "), staffName: r.staff?.name ?? "",
    clientHash: clientKey ? hashPersonal(clientKey) : null, isFirstVisit: visits !== undefined ? visits <= 1 : false,
    status: mapAttendance(r), amount: amount.toFixed(2), source: r.source ?? null,
    raw: {
      // M6 review (`11` §4.4, G.7): no free text of the record (comment, custom fields may hold health answers) and no query of
      // `from_url` except the source keys (an e-mail or a phone in a URL is personal data)
      id: r.id, attendance: r.attendance, source: r.source, from_url: sourceUrlOnly(r.from_url), paid_full: r.paid_full ?? null,
      prepaid: r.prepaid ?? null, create_date: r.create_date ?? null, last_change_date: r.last_change_date ?? null, deleted: r.deleted ?? false,
      visit_attendance: r.visit_attendance ?? null, visit_id: r.visit_id ?? null, resource_instance_ids: r.resource_instance_ids ?? [], seance_length: r.seance_length ?? r.length ?? null,
      ...(historic ? { historic: true } : {}),
    } as Record<string, unknown>,
    syncedAt: new Date(),
    // 0029: the lines of the visit, the visit id and the comment (C3 for the AI: a separate column, never in `raw`)
    altegioServices: (r.services ?? []).map((x) => ({ id: x.id ?? null, title: x.title ?? "", cost: Number(x.cost_to_pay ?? x.cost ?? 0), amount: Number(x.amount ?? 1), discount: Number(x.discount ?? 0) })),
    altegioVisitId: r.visit_id ? String(r.visit_id) : null,
    altegioComment: typeof r.comment === "string" && r.comment.trim() ? r.comment.slice(0, 4000) : null,
  };
  // CRM link: the client becomes (or matches) a contact; raw phone lives only in the CRM contact.
  let contactId: string | null = null;
  if (r.client && (r.client.phone || r.client.name)) {
    const c = await findOrCreateContact("polar", "altegio", { name: r.client.name, phone: r.client.phone, email: r.client.email });
    contactId = c.id;
    if (!c.altegioClientId && r.client.id) await db().update(schema.contacts).set({ altegioClientId: String(r.client.id) }).where(eq(schema.contacts.id, c.id));
  }
  const full = { ...row, contactId };
  // Only Altegio-owned columns are overwritten; manual-booking fields (endsAt, guests, serviceKey, passId, origin, createdBy) are never in
  // `set`, and rows with origin != 'altegio' are not updated at all. `resourceKey` is written only when Altegio names a known resource.
  await db().insert(schema.bookings).values({ ...full, resourceKey }).onConflictDoUpdate({ target: schema.bookings.id, set: resourceKey ? { ...full, resourceKey } : full, setWhere: eq(schema.bookings.origin, "altegio") });
  if (contactId && !opts.skipStats) await refreshVisitStats(contactId);
  return true;
}

const FROM_URL_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gp_c", "gp_as", "gp_ad"];
/** `from_url` of an Altegio record reduced to scheme + host + path + the UTM / gp_* keys (no click ids, nothing else of the query). */
export function sourceUrlOnly(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  try {
    const u = new URL(v.slice(0, 2000));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const q = new URLSearchParams();
    for (const k of FROM_URL_KEYS) { const x = u.searchParams.get(k); if (x) q.set(k, x.slice(0, 120)); }
    const path = u.pathname.split("/").map((seg) => (/@|%40/.test(seg) || /\d{6,}/.test(seg) ? ":redacted" : seg)).join("/");
    return `${u.protocol}//${u.host}${path}${q.size ? `?${q}` : ""}`.slice(0, 500);
  } catch { return null; }
}

/** attendance: 1 attended, 0 waiting, -1 no-show, 2 confirmed (Altegio convention). */
export function mapAttendance(r: AltegioRecord): string {
  if (r.deleted) return "cancelled";
  const a = r.attendance ?? r.visit_attendance ?? 0;
  if (a === 1) return "attended";
  if (a === -1) return "no_show";
  return "booked";
}

/** Recompute visits, last visit and money for a contact (payments + Altegio bookings; see crm/stats.ts). */
export async function refreshVisitStats(contactId: string) {
  await recomputeContactStats(contactId);
}

/**
 * Records of Altegio for a window (every 30 minutes; the weekly 90-day reconcile). Keys from `altegioCreds()` (the connection in
 * «Подключения», the environment as the fallback); requests go through the shared limit queue of `altegio/client`.
 */
export async function syncAltegio(daysBack = 30, daysForward = 14) {
  const c = await altegioCreds();
  if (!c) return { skipped: "altegio not configured" };
  const start = day(new Date(Date.now() - daysBack * 86_400_000));
  const end = day(new Date(Date.now() + daysForward * 86_400_000));
  let page = 1, n = 0;
  for (;;) {
    let rows: AltegioRecord[];
    try {
      const body = await altegioCall<AltegioRecord[]>(c, "GET", `/records/${encodeURIComponent(c.companyId)}`, { query: { start_date: start, end_date: end, page, count: 200, include_finance_transactions: 0 } });
      rows = body.data ?? [];
    } catch (err) {
      throw redactError(err, [c.partnerToken, c.userToken], "Altegio: ");
    }
    for (const r of rows) {
      if (await upsertAltegioRecord(r)) n++;
    }
    if (rows.length < 200 || page > 50) break;
    page++;
  }
  return { rows: n };
}

// ------------------------------------------------------------------ token refresh

export async function refreshIgToken() {
  const conn = await ig.getConnection();
  if (!conn || conn.mode !== "instagram") return { skipped: true };
  const r = await ig.refreshLongLivedToken(conn);
  if (r) await ig.saveConnection({ ...conn, token: r.token, expiresAt: r.expiresAt });
  return { expiresAt: r?.expiresAt };
}

/**
 * Bind insight rows to panel posts by the remote ids of the deliveries (any channel) and the legacy `posts.ig_media_ids`; the row takes
 * the brand of its post when it has none. Returns how many rows changed.
 */
export async function linkInsightsToPosts(): Promise<number> {
  const rows = await db().select({ id: schema.mediaInsights.igMediaId, postId: schema.mediaInsights.postId, business: schema.mediaInsights.business }).from(schema.mediaInsights);
  if (!rows.length) return 0;
  const byRemote = new Map<string, string>();
  const posts = await db().select({ id: schema.posts.id, ids: schema.posts.igMediaIds }).from(schema.posts).where(eq(schema.posts.status, "published"));
  for (const p of posts) for (const m of p.ids ?? []) byRemote.set(m, p.id);
  const dl = await db().select({ postId: schema.publicationDeliveries.postId, ids: schema.publicationDeliveries.remoteIds }).from(schema.publicationDeliveries).where(eq(schema.publicationDeliveries.status, "published"));
  for (const d of dl) for (const m of d.ids ?? []) byRemote.set(m, d.postId);
  const todo = new Map<string, string[]>();
  for (const r of rows) { const p = byRemote.get(r.id); if (p && r.postId !== p) todo.set(p, [...(todo.get(p) ?? []), r.id]); }
  let n = 0;
  for (const [postId, ids] of todo) {
    await db().update(schema.mediaInsights).set({ postId }).where(inArray(schema.mediaInsights.igMediaId, ids));
    n += ids.length;
  }
  // rows without a brand take the brand of their post
  await db().execute(sql`update media_insights m set business = p.business from posts p where m.post_id = p.id and m.business is null`);
  return n;
}
