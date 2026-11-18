/**
 * Click log of the landings (M4-2, MARKETING-PLAN F.6, `11` §3.3, `04` §3.4). Lawful by default:
 *   - BEFORE the signed LIA (Q-L2, settings `privacy.lia`): only gclid / gbraid / wbraid / fbclid / UTM / path / time are stored —
 *     no IP, no user agent, no referrer;
 *   - AFTER it: the IP is encrypted (`encrypt`, AES-GCM) and kept 30 days (an incident 90, an open claim 180, then deleted); next to it
 *     the /24 (IPv4) or /48 (IPv6) prefix and an HMAC hash with a monthly salt for counting repeats; the UA family, a bot flag and the
 *     referrer domain. No fingerprint, nothing written to the device; time on page only with the visitor's analytics consent.
 *   - non-owners see a masked IP (`1.2.3.x`); a raw IP leaves the panel only in the owner's evidence pack (audited).
 * Sources: `POST /api/t/hit` (the site's SERVER, signed with the site key, rate-limited) or `recordHit()` from a panel landing.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, SiteHit } from "@/lib/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { readKv, writeKv } from "./kv";

export const LIA_KEY = "privacy.lia";
/** Countries the campaigns target (both businesses sell in Latvia) [О: per campaign from `geo_target` when the Google lane stores it]. */
export const TARGET_COUNTRIES = ["LV"];
export type LiaState = { signed: boolean; version: string; signedAt: string | null; by: string | null };
export const RAW_IP_DAYS = 30;
export const INCIDENT_DAYS = 90;
export const CLAIM_DAYS = 180;
export const ROW_DAYS = 90;
const DAY = 86_400_000;

export async function liaState(): Promise<LiaState> {
  return (await readKv<LiaState>(LIA_KEY)) ?? { signed: false, version: "", signedAt: null, by: null };
}
/** Owner with step-up (route): the LIA is signed (version + date) or withdrawn. Withdrawal stops IP collection at once. */
export async function setLia(userId: string, signed: boolean, version: string, now = new Date()): Promise<LiaState> {
  const v: LiaState = { signed, version: version.trim().slice(0, 40) || "v1", signedAt: signed ? now.toISOString() : null, by: userId };
  await writeKv(LIA_KEY, v, now);
  const { withTx, mutate, userActor } = await import("@/lib/mutate");
  await withTx((tx) => mutate(tx, { entityType: "privacy_lia", entityId: "site_hits", actor: userActor(userId), changes: { signed: [!signed, signed], version: [null, v.version] } }));
  return v;
}

// ------------------------------------------------------------------ IP helpers (pure)

export type ParsedIp = { v: 4 | 6; norm: string; prefix: string; cidr: string };
const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function expand6(ip: string): string[] | null {
  if (!/^[0-9a-f:]+$/i.test(ip) || (ip.match(/::/g) ?? []).length > 1) return null;
  const [head, tail] = ip.split("::");
  const h = head ? head.split(":") : [], t = tail !== undefined && tail ? tail.split(":") : [];
  const fill = ip.includes("::") ? 8 - h.length - t.length : 0;
  const parts = [...h, ...Array(Math.max(0, fill)).fill("0"), ...t];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/i.test(p))) return null;
  return parts.map((p) => p.toLowerCase().replace(/^0+(?=.)/, ""));
}

export function parseIp(raw: string | null | undefined): ParsedIp | null {
  if (!raw) return null;
  let ip = raw.trim().replace(/^\[|\]$/g, "");
  if (ip.startsWith("::ffff:") && V4.test(ip.slice(7))) ip = ip.slice(7);
  const m = V4.exec(ip);
  if (m) {
    const o = m.slice(1).map(Number);
    if (o.some((x) => x > 255)) return null;
    const norm = o.join(".");
    return { v: 4, norm, prefix: `${o[0]}.${o[1]}.${o[2]}.0/24`, cidr: `${norm}/32` };
  }
  const p = expand6(ip);
  if (!p) return null;
  const norm = p.join(":");
  return { v: 6, norm, prefix: `${p.slice(0, 3).join(":")}::/48`, cidr: `${p.slice(0, 4).join(":")}::/64` };
}

/** The ONLY widths an exclusion may have (critic P1-17): /32 for IPv4, /64 for IPv6. A /24 is never produced. */
export function exclusionCidr(raw: string): string | null {
  const p = parseIp(raw);
  return p ? p.cidr : null;
}
export function isAllowedExclusion(cidr: string): boolean {
  const [ip, bits] = cidr.split("/");
  const p = parseIp(ip);
  if (!p) return false;
  return (p.v === 4 && bits === "32") || (p.v === 6 && bits === "64");
}

/** `1.2.3.x` / `2001:db8:1::x` for everybody but the owner. */
export function maskIp(raw: string | null): string {
  const p = parseIp(raw);
  if (!p) return "—";
  return p.v === 4 ? `${p.norm.split(".").slice(0, 3).join(".")}.x` : `${p.norm.split(":").slice(0, 3).join(":")}::x`;
}

/** Does `ip` fall into `cidr` (whitelists of own offices)? IPv4 any width; IPv6 by /16-steps. */
export function inCidr(raw: string, cidr: string): boolean {
  const p = parseIp(raw);
  const [base, bitsS] = cidr.includes("/") ? cidr.split("/") : [cidr, ""];
  const b = parseIp(base);
  if (!p || !b || p.v !== b.v) return false;
  const bits = bitsS ? Number(bitsS) : p.v === 4 ? 32 : 128;
  if (p.v === 4) {
    const n = (s: string) => s.split(".").reduce((a, x) => (a << 8) + Number(x), 0) >>> 0;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n(p.norm) & mask) === (n(b.norm) & mask);
  }
  const groups = Math.floor(bits / 16);
  return p.norm.split(":").slice(0, groups).join(":") === b.norm.split(":").slice(0, groups).join(":");
}

/** Salt of the period (month): counting repeats needs no raw IP, and an old hash cannot be matched to a new one. */
export const saltPeriod = (d: Date) => d.toISOString().slice(0, 7);
export function hashIp(norm: string, at: Date): string {
  const key = createHash("sha256").update(`hits:${env().AUTH_SECRET}:${saltPeriod(at)}`).digest();
  return createHmac("sha256", key).update(norm).digest("hex").slice(0, 32);
}

export function uaFamily(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const s = ua.toLowerCase();
  if (/bot|crawl|spider|slurp|headless|phantom|curl|wget|python|httpclient|java\//.test(s)) return "bot";
  if (/edg\//.test(s)) return "edge";
  if (/opr\/|opera/.test(s)) return "opera";
  if (/samsungbrowser/.test(s)) return "samsung";
  if (/firefox|fxios/.test(s)) return "firefox";
  if (/chrome|crios/.test(s)) return "chrome";
  if (/safari/.test(s)) return "safari";
  return "other";
}

const CLICK_PARAMS = ["gclid", "gbraid", "wbraid", "fbclid"] as const;
export function parseLanding(url: string): { path: string; ids: Partial<Record<(typeof CLICK_PARAMS)[number], string>>; utm: Record<string, string> } {
  let u: URL;
  try { u = new URL(url, "https://site.invalid"); } catch { return { path: "/", ids: {}, utm: {} }; }
  const ids: Partial<Record<(typeof CLICK_PARAMS)[number], string>> = {};
  for (const k of CLICK_PARAMS) { const v = u.searchParams.get(k); if (v) ids[k] = v.slice(0, 200); }
  const utm: Record<string, string> = {};
  u.searchParams.forEach((v, k) => { if (/^utm_[a-z]+$/.test(k) && Object.keys(utm).length < 8) utm[k] = v.slice(0, 120); });
  return { path: u.pathname.slice(0, 300) || "/", ids, utm };
}
const domainOf = (ref: string | null | undefined) => { if (!ref) return null; try { return new URL(ref).hostname.slice(0, 120) || null; } catch { return null; } };

// ------------------------------------------------------------------ signature of the site server

/** `SITE_HIT_KEYS="polar:<key>,homestory:<key>"` (Railway; the owner sets them, Q-T1). No key → the endpoint is closed. */
export function siteKey(business: Business): string | null {
  const raw = process.env.SITE_HIT_KEYS ?? "";
  for (const part of raw.split(",")) { const [b, k] = part.split(":"); if (b?.trim() === business && k && k.trim().length >= 16) return k.trim(); }
  return null;
}
/** Is any site key configured? (No key at all → the endpoint is «not set up», 503; a key for another business only → 401.) */
export function anySiteKey(): boolean {
  return (["polar", "homestory"] as Business[]).some((b) => siteKey(b) != null);
}

export const HIT_BODY_MAX = 8_000;
/** Read at most `max` bytes of the body; `null` when it is longer (the rest is never buffered). */
export async function readBodyLimited(req: Request, max = HIT_BODY_MAX): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => undefined); return null; }
    parts.push(value);
  }
  return Buffer.concat(parts.map((p) => Buffer.from(p))).toString("utf8");
}

/**
 * Pre-auth limit of the public endpoint, in memory (no DB before the signature is checked — an unsigned flood must not load Postgres):
 * 120 requests a minute per caller address and 3 000 a minute per process. Per process: several web replicas multiply it (P2).
 */
const PRE = { perIp: 120, global: 3_000, windowMs: 60_000 };
const preHits = new Map<string, { n: number; start: number }>();
let preGlobal = { n: 0, start: 0 };
export function preAuthAllow(ip: string, now = Date.now()): boolean {
  if (now - preGlobal.start >= PRE.windowMs) preGlobal = { n: 0, start: now };
  if (++preGlobal.n > PRE.global) return false;
  if (preHits.size > 20_000) for (const [k, v] of preHits) if (now - v.start >= PRE.windowMs) preHits.delete(k);
  const cur = preHits.get(ip);
  if (!cur || now - cur.start >= PRE.windowMs) { preHits.set(ip, { n: 1, start: now }); return true; }
  return ++cur.n <= PRE.perIp;
}
export function resetPreAuth(): void { preHits.clear(); preGlobal = { n: 0, start: 0 }; seenSigs.clear(); }

/** Replay guard: a signed request is accepted once within the signature window (in memory; one replica — P2 for several). */
const seenSigs = new Map<string, number>();
export function firstSeenSignature(header: string, now = Date.now()): boolean {
  const m = /v1=([0-9a-f]{64})/.exec(header);
  if (!m) return false;
  if (seenSigs.size > 50_000) for (const [k, at] of seenSigs) if (now - at > SIGNATURE_MAX_AGE_S * 2000) seenSigs.delete(k);
  if (seenSigs.has(m[1])) return false;
  seenSigs.set(m[1], now);
  return true;
}

export const SIGNATURE_MAX_AGE_S = 300;
export function signHit(key: string, t: number, body: string): string {
  return `t=${t},v1=${createHmac("sha256", key).update(`${t}.${body}`).digest("hex")}`;
}
export function verifyHitSignature(key: string, header: string | null, body: string, now = new Date()): boolean {
  if (!header) return false;
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header.trim());
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(now.getTime() / 1000 - t) > SIGNATURE_MAX_AGE_S) return false;
  const want = Buffer.from(createHmac("sha256", key).update(`${t}.${body}`).digest("hex"));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got);
}

// ------------------------------------------------------------------ record

export type HitInput = { business: Business; url: string; at?: Date; ip?: string | null; ua?: string | null; referrer?: string | null; consent?: boolean; engagedMs?: number | null; landingPageId?: string | null; source?: "site" | "panel"; geoCountry?: string | null; geoRegion?: string | null };

async function whitelisted(business: Business, ip: string, now: Date): Promise<boolean> {
  const W = schema.adsWhitelists;
  const rows = await db().select().from(W).where(and(eq(W.business, business), sql`${W.kind} in ('ip','cidr')`));
  return rows.some((r) => (!r.validTo || r.validTo > now) && (r.kind === "ip" ? parseIp(r.value)?.norm === parseIp(ip)?.norm : inCidr(ip, r.value)));
}

export async function recordHit(h: HitInput): Promise<SiteHit> {
  const at = h.at ?? new Date();
  const land = parseLanding(h.url);
  const lia = await liaState();
  const ip = lia.signed ? parseIp(h.ip) : null;
  const ua = lia.signed ? h.ua ?? null : null;
  const fam = uaFamily(ua);
  const [row] = await db().insert(schema.siteHits).values({
    business: h.business, landingPageId: h.landingPageId ?? null, ts: at, path: land.path, ...land.ids, utm: land.utm, source: h.source ?? "site",
    ipCipher: ip ? encrypt(ip.norm) : null, ipPrefix: ip?.prefix ?? null, ipHash: ip ? hashIp(ip.norm, at) : null, ipVersion: ip?.v ?? null,
    uaFamily: fam, isBotUa: fam === "bot", referrerDomain: lia.signed ? domainOf(h.referrer) : null,
    geoCountry: lia.signed ? h.geoCountry?.slice(0, 2) ?? null : null, geoRegion: lia.signed ? h.geoRegion?.slice(0, 60) ?? null : null,
    consent: !!h.consent, engagedMs: h.consent && h.engagedMs != null && Number.isFinite(h.engagedMs) ? Math.max(0, Math.min(3_600_000, Math.round(h.engagedMs))) : null,
    whitelisted: ip ? await whitelisted(h.business, ip.norm, at) : false,
  }).returning();
  return row;
}

/** Raw IP of a row — for the owner's evidence pack only (the caller audits). */
export function revealIp(row: Pick<SiteHit, "ipCipher">): string | null {
  if (!row.ipCipher) return null;
  try { return decrypt(row.ipCipher); } catch { return null; }
}

// ------------------------------------------------------------------ retention (daily)

/** Raw IP > 30 days → emptied (unless an incident holds it); rows > 90 days → deleted (unless held); expired holds released. */
export async function pruneHits(now = new Date()): Promise<{ ipCleared: number; deleted: number; hourly: number }> {
  const H = schema.siteHits;
  const notHeld = or(isNull(H.holdUntil), lt(H.holdUntil, now));
  const cleared = await db().update(H).set({ ipCipher: null }).where(and(isNotNull(H.ipCipher), lt(H.ts, new Date(now.getTime() - RAW_IP_DAYS * DAY)), notHeld)).returning({ id: H.id });
  const deleted = await db().delete(H).where(and(lt(H.ts, new Date(now.getTime() - ROW_DAYS * DAY)), notHeld)).returning({ id: H.id });
  const { pruneHourly } = await import("./hourly");
  return { ipCleared: cleared.length, deleted: deleted.length, hourly: await pruneHourly(now) };
}

/**
 * Keep the hits of a suspicious cluster (90 days) or of an open claim in Google (180 days). M4 review: the hold never reaches beyond
 * 180 days from the VISIT itself (`11` §3.3 п.2 «максимум 180 дней, затем удаление») and never shortens an existing hold — repeated
 * exports of the evidence pack can no longer extend a raw IP forever.
 */
export async function holdIncident(business: Business, alertId: string, hashes: string[], from: Date, to: Date, claim = false, now = new Date()): Promise<number> {
  if (!hashes.length) return 0;
  const H = schema.siteHits;
  const until = new Date(now.getTime() + (claim ? CLAIM_DAYS : INCIDENT_DAYS) * DAY);
  const holdUntil = sql`greatest(coalesce(${H.holdUntil}, ${H.ts}), least(${until.toISOString()}::timestamptz, ${H.ts} + make_interval(days => ${CLAIM_DAYS})))`;
  const rows = await db().update(H).set({ holdUntil, alertId })
    .where(and(eq(H.business, business), gte(H.ts, from), lt(H.ts, to), sql`${H.ipHash} in (${sql.join(hashes.map((h) => sql`${h}`), sql`, `)})`)).returning({ id: H.id });
  return rows.length;
}

/** For the sweep: visits with the click id of the platform in [from, to), repeats by exact IP, timed / short visits. */
export async function hitStats(business: Business, platform: "meta" | "google", from: Date, to: Date, campaignName: string | null = null): Promise<import("./signals").HitStats | null> {
  const H = schema.siteHits;
  const [any] = await db().select({ n: sql<number>`count(*)::int` }).from(H).where(and(eq(H.business, business), gte(H.ts, new Date(from.getTime() - 7 * DAY))));
  if (!any?.n) return null; // no log at all for this business: the site signs are «unavailable», not «0»
  const byPlatform = platform === "google" ? sql`(${H.gclid} is not null or ${H.gbraid} is not null or ${H.wbraid} is not null)` : sql`${H.fbclid} is not null`;
  // several campaigns on the platform: only the visits whose utm_campaign names this one (the naming convention = utm_campaign)
  const click = campaignName ? sql`(${byPlatform} and lower(${H.utm}->>'utm_campaign') = ${campaignName.trim().toLowerCase()})` : byPlatform;
  const [agg] = await db().select({
    visits: sql<number>`count(*) filter (where ${click} and not ${H.isBotUa})::int`,
    timed: sql<number>`count(*) filter (where ${H.engagedMs} is not null)::int`,
    short: sql<number>`count(*) filter (where ${H.engagedMs} is not null and ${H.engagedMs} < 3000)::int`,
    withIp: sql<number>`count(*) filter (where ${H.ipHash} is not null)::int`,
    geoKnown: sql<number>`count(*) filter (where ${click} and ${H.geoCountry} is not null)::int`,
    outside: sql<number>`count(*) filter (where ${click} and ${H.geoCountry} is not null and upper(${H.geoCountry}) not in (${sql.join(TARGET_COUNTRIES.map((c) => sql`${c}`), sql`, `)}))::int`,
  }).from(H).where(and(eq(H.business, business), gte(H.ts, from), lt(H.ts, to)));
  const lia = await liaState();
  let ipRepeats: { hash: string; clicks: number }[] | null = null;
  if (lia.signed) {
    const rows = await db().select({ hash: H.ipHash, n: sql<number>`count(*)::int` }).from(H)
      .where(and(eq(H.business, business), gte(H.ts, from), lt(H.ts, to), isNotNull(H.ipHash), eq(H.whitelisted, false), click)).groupBy(H.ipHash);
    ipRepeats = rows.map((r) => ({ hash: r.hash!, clicks: r.n })).sort((a, b) => b.clicks - a.clicks);
  }
  return { clickVisits: agg?.visits ?? 0, ipRepeats, timedVisits: agg?.timed ?? 0, shortVisits: agg?.short ?? 0, outsideGeo: agg?.geoKnown ? agg.outside : null };
}

