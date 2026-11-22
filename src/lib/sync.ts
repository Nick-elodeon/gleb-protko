import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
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

export async function syncInstagramInsights() {
  const conn = await ig.getConnection();
  if (!conn) return { skipped: "instagram not connected" };
  const media = await ig.listRecentMedia(conn, 40);
  const ours = await db().select({ id: schema.posts.id, ids: schema.posts.igMediaIds }).from(schema.posts)
    .where(eq(schema.posts.status, "published"));
  const postByMedia = new Map<string, string>();
  for (const p of ours) for (const m of p.ids) postByMedia.set(m, p.id);

  for (const m of media) {
    const ins = await ig.mediaInsights(conn, m.id);
    const row = {
      igMediaId: m.id, postId: postByMedia.get(m.id) ?? null, mediaType: m.media_product_type ?? m.media_type,
      permalink: m.permalink ?? null, postedAt: m.timestamp ? new Date(m.timestamp) : null,
      views: ins.views ?? 0, reach: ins.reach ?? 0, likes: m.like_count ?? 0, comments: m.comments_count ?? 0,
      saves: ins.saved ?? 0, shares: ins.shares ?? 0, interactions: ins.total_interactions ?? 0, raw: ins, fetchedAt: new Date(),
    };
    await db().insert(schema.mediaInsights).values(row).onConflictDoUpdate({ target: schema.mediaInsights.igMediaId, set: row });
  }

  // Stories are not in /media after 24 h — fetch insights for our published story ids directly.
  const since = new Date(Date.now() - 2 * 86_400_000);
  const stories = await db().select().from(schema.posts)
    .where(and(eq(schema.posts.format, "story"), eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, since)));
  for (const s of stories) {
    for (const id of s.igMediaIds) {
      const ins = await ig.mediaInsights(conn, id);
      if (!Object.keys(ins).length) continue;
      const row = {
        igMediaId: id, postId: s.id, mediaType: "STORY", permalink: null, postedAt: s.publishedAt,
        views: ins.views ?? 0, reach: ins.reach ?? 0, likes: 0, comments: 0, saves: 0, shares: ins.shares ?? 0,
        interactions: ins.total_interactions ?? 0, raw: ins, fetchedAt: new Date(),
      };
      await db().insert(schema.mediaInsights).values(row).onConflictDoUpdate({ target: schema.mediaInsights.igMediaId, set: row });
    }
  }

  const y = new Date(Date.now() - 86_400_000);
  const acc = await ig.accountInsights(conn, new Date(y.getTime() - 86_400_000), y).catch(() => null);
  if (acc) {
    const r = { day: day(y), followers: acc.followers ?? null, reach: acc.reach ?? null, views: acc.views ?? null, profileLinksTaps: acc.profile_links_taps ?? null, raw: acc as Record<string, unknown> };
    await db().insert(schema.accountDaily).values(r).onConflictDoUpdate({ target: schema.accountDaily.day, set: r });
  }
  return { media: media.length, stories: stories.length };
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

export async function linkInsightsToPosts() {
  const rows = await db().select().from(schema.posts).where(and(eq(schema.posts.status, "published"), isNotNull(schema.posts.publishedAt)));
  for (const p of rows) {
    if (!p.igMediaIds.length) continue;
    await db().update(schema.mediaInsights).set({ postId: p.id }).where(inArray(schema.mediaInsights.igMediaId, p.igMediaIds));
  }
}
