/**
 * Social accounts of a brand (`social_connections`): tokens ONLY encrypted (`encrypt()` + `token_kid`), refreshed, checked and
 * revoked here. A token is decrypted in memory for one call and never returned, logged, audited or put in an event.
 * The browser gets `ConnectionView` (status words, no secret). Revoke and bind are owner actions (`content.connect`, step-up
 * is required by the route / server action that calls them).
 */
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { SocialChannel } from "@/lib/db/schema/content-foundation";
import { decrypt, encrypt } from "@/lib/crypto";
import { currentKid, canReadKid } from "@/lib/crypto";
import * as ig from "@/lib/instagram";
import { mutate, withTx, SYSTEM, type Actor } from "@/lib/mutate";
import { adapterFor } from "./adapters";
import { redact, safeMessage } from "./redact";
import type { Auth, Network } from "./types";
import { NETWORKS, NETWORK_LABEL } from "./types";

type Row = typeof schema.socialConnections.$inferSelect;
const C = schema.socialConnections;
export const EXPIRING_DAYS = 7;
const DAY = 86_400_000;

export class TokenUnreadable extends Error {
  constructor(message = "Токен нельзя прочитать: ключ шифрования сменился. Подключите аккаунт заново.") { super(message); }
}

/** Scopes a network needs to publish. */
export const PUBLISH_SCOPES: Record<Network, string[]> = {
  instagram: ["instagram_basic", "instagram_content_publish"],
  facebook: ["pages_show_list", "pages_manage_posts", "pages_read_engagement"],
  threads: ["threads_basic", "threads_content_publish"],
};

// Meta's own user id lives in `social_connections.meta.metaUid` (migration 0011): the data-deletion callback finds the connections
// of that person by it. Rows saved before 0011 may still carry the old pseudo scope `@uid:<id>`: it is read as a fallback and never shown.
const LEGACY_UID = "@uid:";
export const metaUidOf = (r: { meta?: { metaUid?: string } | null; scopes: readonly string[] }) =>
  r.meta?.metaUid ?? r.scopes.find((s) => s.startsWith(LEGACY_UID))?.slice(LEGACY_UID.length) ?? null;
export const visibleScopes = (scopes: readonly string[]) => scopes.filter((s) => !s.startsWith("@"));
export const missingScopes = (network: Network, scopes: readonly string[]) => PUBLISH_SCOPES[network].filter((s) => !scopes.includes(s));

// ------------------------------------------------------------------ token in / out

/** The token of a connection, decrypted for one use. Throws `TokenUnreadable` (and records `broken`) when the key changed. */
export function tokenOf(row: Pick<Row, "tokenCipher" | "tokenKid">): string {
  if (!row.tokenCipher) throw new TokenUnreadable("У подключения нет токена: подключите аккаунт заново.");
  if (!canReadKid(row.tokenKid)) throw new TokenUnreadable();
  try { return decrypt(row.tokenCipher); } catch { throw new TokenUnreadable(); }
}

export function authOf(row: Row): Auth {
  return { token: tokenOf(row), externalId: row.externalId, mode: row.channel === "threads" ? "threads" : "facebook" };
}

export type SaveInput = {
  business: Business; channel: SocialChannel; externalId: string; username?: string | null; token: string;
  expiresAt?: Date | null; scopes: string[]; metaUid?: string | null; connectedBy?: string | null; status?: "pending" | "active";
};

/**
 * Store (or re-authorise) an account. A connection already bound to a brand keeps its brand and status; a revoked one comes
 * back as `pending` (it must be bound again by an explicit action).
 */
export async function saveConnection(input: SaveInput, actor: Actor = SYSTEM): Promise<Row> {
  return withTx(async (tx) => {
    const [ex] = await tx.select().from(C).where(and(eq(C.channel, input.channel), eq(C.externalId, input.externalId))).for("update");
    const cipher = encrypt(input.token);
    const scopes = visibleScopes(input.scopes);
    const meta = input.metaUid ? { metaUid: input.metaUid } : undefined;
    if (ex) {
      const status = ex.status === "active" ? "active" : (input.status ?? "pending");
      const [row] = await tx.update(C).set({
        tokenCipher: cipher, tokenKid: currentKid(), tokenExpiresAt: input.expiresAt ?? null, scopes, ...(meta ? { meta: { ...ex.meta, ...meta } } : {}), username: input.username ?? ex.username,
        health: "unknown", status, revokedAt: null, updatedAt: new Date(), connectedBy: input.connectedBy ?? ex.connectedBy,
        ...(ex.status === "revoked" ? { business: input.business } : {}),
      }).where(eq(C.id, ex.id)).returning();
      await mutate(tx, {
        entityType: "social_connection", entityId: row.id, actor,
        changes: { status: [ex.status, row.status], tokenReplaced: [false, true] },
        event: { name: "social.connection_changed", data: { connectionId: row.id, channel: row.channel, status: row.status }, business: row.business },
      });
      return row;
    }
    const [row] = await tx.insert(C).values({
      business: input.business, channel: input.channel, externalId: input.externalId, username: input.username ?? null, tokenCipher: cipher, tokenKid: currentKid(),
      tokenExpiresAt: input.expiresAt ?? null, scopes, meta: meta ?? {}, status: input.status ?? "pending", connectedBy: input.connectedBy ?? null,
    }).returning();
    await mutate(tx, {
      entityType: "social_connection", entityId: row.id, actor, action: "create", changes: { channel: [null, row.channel], status: [null, row.status], business: [null, row.business] },
      event: { name: "social.connection_changed", data: { connectionId: row.id, channel: row.channel, status: row.status }, business: row.business },
    });
    return row;
  });
}

// ------------------------------------------------------------------ state, views

export type ConnectionState = "connected" | "expiring" | "expired" | "broken" | "revoked" | "pending";
export const STATE_LABEL: Record<ConnectionState, string> = {
  connected: "Подключено", expiring: "Скоро истечёт", expired: "Истекло", broken: "Нужно переподключить", revoked: "Отозвано", pending: "Ждёт привязки к бренду",
};

export function connectionState(r: Pick<Row, "status" | "health" | "tokenExpiresAt" | "tokenCipher">, now = new Date()): ConnectionState {
  if (r.status === "revoked") return "revoked";
  if (r.status === "pending") return "pending";
  if (!r.tokenCipher) return "broken";
  if (r.tokenExpiresAt && r.tokenExpiresAt.getTime() <= now.getTime()) return "expired";
  if (r.health === "broken") return "broken";
  if ((r.tokenExpiresAt && r.tokenExpiresAt.getTime() - now.getTime() < EXPIRING_DAYS * DAY) || r.health === "expiring") return "expiring";
  return "connected";
}
/** May a delivery use this connection now. `expiring` still works. */
export const usable = (s: ConnectionState) => s === "connected" || s === "expiring";

export type ConnectionView = {
  id: string; business: Business; channel: SocialChannel; channelLabel: string; username: string | null; externalId: string;
  state: ConnectionState; stateLabel: string; status: string; health: string; healthCheckedAt: string | null; tokenExpiresAt: string | null;
  scopes: string[]; missingScopes: string[]; hasToken: boolean; canPublish: boolean;
};

export function toView(r: Row, now = new Date()): ConnectionView {
  const state = connectionState(r, now);
  const missing = isNetwork(r.channel) ? missingScopes(r.channel, r.scopes) : [];
  return {
    id: r.id, business: r.business, channel: r.channel, channelLabel: NETWORK_LABEL[r.channel as Network] ?? r.channel, username: r.username, externalId: r.externalId,
    state, stateLabel: STATE_LABEL[state], status: r.status, health: r.health, healthCheckedAt: r.healthCheckedAt?.toISOString() ?? null,
    tokenExpiresAt: r.tokenExpiresAt?.toISOString() ?? null, scopes: visibleScopes(r.scopes), missingScopes: missing, hasToken: Boolean(r.tokenCipher),
    canPublish: usable(state) && missing.length === 0,
  };
}
const isNetwork = (c: string): c is Network => (NETWORKS as readonly string[]).includes(c);

export async function listConnections(opts: { businesses?: Business[] } = {}): Promise<ConnectionView[]> {
  const rows = await db().select().from(C).where(opts.businesses ? inArray(C.business, opts.businesses) : undefined).orderBy(desc(C.createdAt));
  const now = new Date();
  return rows.map((r) => toView(r, now));
}

/** The account a delivery of this brand and network may use now (null → manual or legacy). */
export async function activeConnectionFor(business: Business, network: Network, now = new Date()): Promise<Row | null> {
  const rows = await db().select().from(C).where(and(eq(C.business, business), eq(C.channel, network), eq(C.status, "active"))).orderBy(desc(C.updatedAt));
  return rows.find((r) => usable(connectionState(r, now)) && missingScopes(network, r.scopes).length === 0) ?? null;
}

export async function getConnection(id: string): Promise<Row | null> {
  const [r] = await db().select().from(C).where(eq(C.id, id));
  return r ?? null;
}

const norm = (u: string | null | undefined) => (u ?? "").trim().replace(/^@+/u, "").toLowerCase();

export type LegacyInstagram = { configured: boolean; username: string | null; expiresAt: string | null; /** Чей это аккаунт; null — определить нельзя. */ business: Business | null };

/**
 * The old single Instagram account (`ig_account` or env): status for the UI, no secret, and WHICH business it belongs to.
 * The owner says it once (`content.ig_legacy_business`); otherwise the account name is matched with the brand handle of each
 * business (exactly one match counts). A key whose owner cannot be told is not counted for any business: posts go as a package.
 */
export async function legacyInstagram(): Promise<LegacyInstagram> {
  const [row] = await db().select().from(schema.igAccount).limit(1);
  const c = row ? null : await ig.getConnection().catch(() => null);
  const configured = Boolean(row) || Boolean(c);
  if (!configured) return { configured: false, username: null, expiresAt: null, business: null };
  const { getSetting } = await import("@/lib/settings");
  const said = await getSetting("content.ig_legacy_business").catch(() => "");
  let business: Business | null = said === "polar" || said === "homestory" ? said : null;
  const username = row?.username ?? null;
  if (!business && norm(username)) {
    const { loadBrand } = await import("../carousel/brand");
    const hit: Business[] = [];
    for (const b of ["polar", "homestory"] as const) if (norm((await loadBrand(b).catch(() => null))?.handle) === norm(username)) hit.push(b);
    if (hit.length === 1) business = hit[0];
  }
  return { configured, username, expiresAt: row?.tokenExpiresAt?.toISOString() ?? null, business };
}

/** How a post of this business reaches Instagram: its own connection, the old key (only if it is this business's), or a package by hand. */
export type InstagramPath = { kind: "connection"; connection: Row } | { kind: "legacy"; username: string | null } | { kind: "manual" };
export async function instagramPath(business: Business, now = new Date()): Promise<InstagramPath> {
  const own = await activeConnectionFor(business, "instagram", now);
  if (own) return { kind: "connection", connection: own };
  const old = await legacyInstagram().catch(() => null);
  if (old?.configured && old.business === business) return { kind: "legacy", username: old.username };
  return { kind: "manual" };
}

// ------------------------------------------------------------------ bind, revoke

/** Bind a found account to a brand: only by this explicit call (owner action or a decided `content.connect`). */
export async function bindCandidate(id: string, business: Business, actor: Actor, approvalId?: string | null): Promise<Row> {
  return withTx(async (tx) => {
    const [ex] = await tx.select().from(C).where(eq(C.id, id)).for("update");
    if (!ex) throw new Error("Аккаунт не найден.");
    if (ex.status === "revoked") throw new Error("Подключение отозвано: войдите через Meta заново.");
    if (!isNetwork(ex.channel)) throw new Error("Неизвестная сеть.");
    const miss = missingScopes(ex.channel, ex.scopes);
    if (miss.length) throw new Error(`Не выданы права: ${miss.join(", ")}. Подключите аккаунт ещё раз и разрешите всё запрошенное.`);
    // One account lives in one brand: it cannot be moved silently from the brand that already uses it.
    if (ex.status === "active" && ex.business !== business) throw new Error("Аккаунт уже привязан к другому бренду: сначала отзовите подключение.");
    const [row] = await tx.update(C).set({ status: "active", business, approvalId: approvalId ?? ex.approvalId, connectedBy: actor.id ?? ex.connectedBy, updatedAt: new Date() }).where(eq(C.id, id)).returning();
    await mutate(tx, {
      entityType: "social_connection", entityId: id, actor,
      changes: { status: [ex.status, "active"], business: [ex.business, business] },
      event: { name: "social.connection_changed", data: { connectionId: id, channel: row.channel, status: "active" }, business },
    });
    return row;
  });
}

/** Revoke: token deleted at once, queued deliveries of the account cancelled. Owner only (route checks `content.connect` + step-up). */
export async function revokeConnection(id: string, actor: Actor, reason = "Отозвано владельцем"): Promise<Row> {
  const ex = await getConnection(id);
  if (!ex) throw new Error("Аккаунт не найден.");
  // Best effort at the network first (needs the token): a failure must not keep the token alive here.
  if (ex.tokenCipher && isNetwork(ex.channel)) {
    try { await adapterFor(ex.channel).revoke?.(authOf(ex)); } catch { /* the token is deleted below anyway */ }
  }
  return withTx(async (tx) => {
    const [row] = await tx.update(C).set({ status: "revoked", tokenCipher: null, tokenKid: null, tokenExpiresAt: null, health: "unknown", revokedAt: new Date(), updatedAt: new Date() })
      .where(eq(C.id, id)).returning();
    const cancelled = await tx.update(schema.publicationDeliveries).set({ status: "cancelled", error: reason, errorCode: "connection_revoked", finishedAt: new Date() })
      .where(and(eq(schema.publicationDeliveries.connectionId, id), eq(schema.publicationDeliveries.status, "queued"))).returning({ id: schema.publicationDeliveries.id });
    await mutate(tx, {
      entityType: "social_connection", entityId: id, actor,
      changes: { status: [ex.status, "revoked"], cancelledDeliveries: [0, cancelled.length] },
      event: { name: "social.connection_changed", data: { connectionId: id, channel: row.channel, status: "revoked" }, business: row.business },
    });
    return row;
  });
}

// ------------------------------------------------------------------ health and refresh

async function setHealth(row: Row, health: "ok" | "expiring" | "broken", actor: Actor, why?: string) {
  await withTx(async (tx) => {
    const [r] = await tx.update(C).set({ health, healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(C.id, row.id)).returning();
    const changed = row.health !== health;
    if (changed) {
      await mutate(tx, {
        entityType: "social_connection", entityId: row.id, actor, changes: { health: [row.health, health], ...(why ? { reason: [null, redact(why).slice(0, 200)] } : {}) },
        event: health === "ok" ? undefined : { name: "social.connection_changed", data: { connectionId: row.id, channel: r.channel, status: health === "broken" ? "broken" : "expiring" }, business: r.business },
      });
    }
  });
}

/** Another job (insights sync) met an auth error with this account's token: record `broken` (the owner sees «Нужно переподключить»). Never throws. */
export async function markConnectionBroken(id: string, why: string, actor: Actor = SYSTEM): Promise<void> {
  try {
    const row = await getConnection(id);
    if (row && row.status === "active") await setHealth(row, "broken", actor, why);
  } catch { /* best effort */ }
}

/** Ask the network if the account still works. Never throws. */
export async function checkHealth(id: string, actor: Actor = SYSTEM): Promise<ConnectionView | null> {
  const row = await getConnection(id);
  if (!row || row.status !== "active" || !isNetwork(row.channel)) return row ? toView(row) : null;
  let auth: Auth;
  try { auth = authOf(row); } catch (e) { await setHealth(row, "broken", actor, safeMessage(e)); return toView((await getConnection(id))!); }
  try {
    const h = await adapterFor(row.channel).health(auth);
    const near = row.tokenExpiresAt && row.tokenExpiresAt.getTime() - Date.now() < EXPIRING_DAYS * DAY;
    await setHealth(row, h.ok ? (near ? "expiring" : "ok") : "broken", actor, h.message);
  } catch (e) {
    await setHealth(row, "broken", actor, safeMessage(e, [auth.token]));
  }
  return toView((await getConnection(id))!);
}

/** Refresh a long-lived token. Returns false when this kind of token does not refresh or the refresh failed. */
export async function refreshConnection(id: string, actor: Actor = SYSTEM): Promise<boolean> {
  const row = await getConnection(id);
  if (!row || row.status !== "active" || !isNetwork(row.channel)) return false;
  const adapter = adapterFor(row.channel);
  if (!adapter.refresh) return false;
  let auth: Auth;
  try { auth = authOf(row); } catch { return false; }
  try {
    const r = await adapter.refresh(auth);
    if (!r) return false;
    await withTx(async (tx) => {
      await tx.update(C).set({ tokenCipher: encrypt(r.token), tokenKid: currentKid(), tokenExpiresAt: r.expiresAt, health: "ok", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(C.id, id));
      await mutate(tx, { entityType: "social_connection", entityId: id, actor, changes: { tokenReplaced: [false, true], tokenExpiresAt: [row.tokenExpiresAt?.toISOString() ?? null, r.expiresAt?.toISOString() ?? null] } });
    });
    return true;
  } catch {
    return false;
  }
}

/** Worker, hourly: refresh tokens that expire within 14 days, check health once a day, expire what ran out. */
export async function maintainConnections(now = new Date()): Promise<{ refreshed: number; checked: number; expired: number }> {
  const rows = await db().select().from(C).where(eq(C.status, "active"));
  let refreshed = 0, checked = 0, expired = 0;
  for (const r of rows) {
    if (r.tokenExpiresAt && r.tokenExpiresAt.getTime() <= now.getTime()) {
      if (r.health !== "broken") { await setHealth(r, "broken", SYSTEM, "Срок токена вышел"); expired++; }
      continue;
    }
    if (r.tokenExpiresAt && r.tokenExpiresAt.getTime() - now.getTime() < 14 * DAY && (await refreshConnection(r.id))) { refreshed++; continue; }
    if (!r.healthCheckedAt || now.getTime() - r.healthCheckedAt.getTime() > DAY) { await checkHealth(r.id); checked++; }
  }
  return { refreshed, checked, expired };
}

/** Connections of the brand per network, for the approval card and the package (no secrets). */
export async function connectionSummaryFor(business: Business): Promise<Record<Network, { state: ConnectionState | "none"; username: string | null }>> {
  const rows = await db().select().from(C).where(and(eq(C.business, business), ne(C.status, "revoked")));
  const out = {} as Record<Network, { state: ConnectionState | "none"; username: string | null }>;
  for (const n of NETWORKS) {
    const r = rows.filter((x) => x.channel === n && x.status === "active").sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    out[n] = r ? { state: connectionState(r), username: r.username } : { state: "none", username: null };
  }
  return out;
}
