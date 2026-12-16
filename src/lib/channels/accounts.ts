/**
 * Аккаунты каналов (`channel_accounts`, 0056): номер WhatsApp, Instagram, страница Messenger, Telegram-бот, ящик, формы, лид-формы.
 *
 * - `getAccount(channel, externalId)` — строка таблицы, а если её нет — то, что известно из настроек сервера (env), без записи;
 * - `businessForAccount(channel, externalId)` — адаптер для распределения входящих (`lib/crm/routing.ts → resolveBusinessForAccount`):
 *   предприятие канала или null («Не распределено»);
 * - `syncAccountsFromEnv()` — переносит в таблицу то, что уже настроено на сервере (env остаётся запасным путём, ничего не ломается);
 * - токен: `credentialId` (integration_credentials, WhatsApp: ключ вводит владелец) → `connectionId` (social_connections, страница
 *   Meta после «Войти через Meta») → env. Секрет никогда не возвращается в браузер.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import type { Business } from "../db/schema";
import type { ChannelAccount, ChannelAccountMeta, ChannelAccountStatus, ChannelKind, WaProvider } from "../db/schema/channels";

export type { ChannelKind, ChannelAccount, ChannelAccountStatus, WaProvider };

const A = () => schema.channelAccounts;
const BIZ: Business[] = ["homestory", "polar"];
const up = (b: Business) => (b === "polar" ? "POLAR" : "HOMESTORY") as "POLAR" | "HOMESTORY";

/** An account as the code sees it: a table row or a virtual one built from env (`id: null`). */
export type AccountRef = Pick<ChannelAccount, "channel" | "business" | "externalId" | "display" | "defaultService" | "provider" | "credentialId" | "connectionId" | "status" | "inBitrix" | "meta" | "source"> & { id: string | null };

/** What env knows: every configured account (the old single-token setup). */
export function envAccounts(): AccountRef[] {
  const e = env();
  const out: AccountRef[] = [];
  const base = { display: "", defaultService: null, provider: null, credentialId: null, connectionId: null, status: "connected" as const, inBitrix: false, meta: {}, source: "env", id: null };
  for (const b of BIZ) {
    const B = up(b);
    const wa = e[`WHATSAPP_PHONE_ID_${B}`];
    // the number names its business even without a token (inbound routing); sending needs the token
    if (wa) out.push({ ...base, channel: "whatsapp", business: b, externalId: wa, provider: "meta", status: e.WHATSAPP_TOKEN ? "connected" : "attention" });
    const ig = e[`IG_INBOX_ID_${B}`];
    if (ig) out.push({ ...base, channel: "instagram", business: b, externalId: ig, status: e[`IG_INBOX_TOKEN_${B}`] ? "connected" : "attention" });
    const page = e[`META_PAGE_ID_${B}`];
    if (page) out.push({ ...base, channel: "lead_ads", business: b, externalId: page });
    if (e[`TG_CLIENT_BOT_${B}`]) out.push({ ...base, channel: "telegram", business: b, externalId: `tg-${b}` });
    const from = e[`EMAIL_FROM_${B}`]?.toLowerCase().match(/[^<\s]+@[^>\s]+/)?.[0];
    if (from && e.POSTMARK_TOKEN) out.push({ ...base, channel: "email", business: b, externalId: from, display: from });
  }
  return out;
}

const norm = (channel: ChannelKind, id: string) => (channel === "email" ? id.trim().toLowerCase() : id.trim());

/** The account of an inbound event. A row wins; without one, the env setup; null — unknown. */
export async function getAccount(channel: ChannelKind, externalId: string): Promise<AccountRef | null> {
  const id = norm(channel, externalId);
  if (!id) return null;
  const [row] = await db().select().from(A()).where(and(eq(A().channel, channel), eq(A().externalId, id))).limit(1);
  if (row) return row;
  return envAccounts().find((a) => a.channel === channel && a.externalId === id) ?? null;
}

/**
 * Adapter for the routing of the inbox (`resolveBusinessForAccount`): the business of the account the message came to. An account
 * switched off in «Каналы» still names its business (messages are never lost), only sending is refused.
 */
export async function businessForAccount(channel: ChannelKind, externalId: string): Promise<Business | null> {
  return (await getAccount(channel, externalId))?.business ?? null;
}

/** The account a reply goes out through: connected rows first (newest), then env. */
export async function accountFor(business: Business, channel: ChannelKind): Promise<AccountRef | null> {
  const rows = await db().select().from(A()).where(and(eq(A().business, business), eq(A().channel, channel))).orderBy(desc(A().updatedAt));
  const live = rows.find((r) => r.status !== "off" && (r.credentialId || r.connectionId));
  if (live) return live;
  // an env row (synced) carries no token reference: the token is in env, so the env account is the sending one
  const env = envAccounts().find((a) => a.business === business && a.channel === channel);
  if (env && !rows.some((r) => r.externalId === env.externalId && r.status === "off")) return env;
  return null;
}

/** Upsert env-configured accounts as `source = env`; a row made in the panel is never overwritten. Returns how many were new. */
export async function syncAccountsFromEnv(): Promise<number> {
  let n = 0;
  for (const a of envAccounts()) {
    const [row] = await db().insert(A()).values({
      channel: a.channel, business: a.business, externalId: a.externalId, display: a.display, provider: a.provider,
      status: a.status, source: "env",
    }).onConflictDoNothing().returning({ id: A().id });
    if (row) n++;
  }
  return n;
}

export async function listAccounts(businesses?: Business[]): Promise<ChannelAccount[]> {
  const q = db().select().from(A());
  const rows = businesses ? await q.where(inArray(A().business, businesses)) : await q;
  return rows.sort((a, b) => a.channel.localeCompare(b.channel) || a.business.localeCompare(b.business));
}

export async function getAccountById(id: string): Promise<ChannelAccount | null> {
  const [row] = await db().select().from(A()).where(eq(A().id, id));
  return row ?? null;
}

/** «Последнее сообщение»: when the account got an inbound message (only rows; env accounts have no row until synced). */
export async function touchInbound(channel: ChannelKind, externalId: string, at = new Date()) {
  await db().update(A()).set({ lastInboundAt: sql`greatest(coalesce(${A().lastInboundAt}, ${at.toISOString()}::timestamptz), ${at.toISOString()}::timestamptz)` })
    .where(and(eq(A().channel, channel), eq(A().externalId, norm(channel, externalId))));
}

export async function setAccountHealth(id: string, p: { status?: ChannelAccountStatus; lastError?: string | null; meta?: ChannelAccountMeta }) {
  const cur = await getAccountById(id);
  if (!cur) return;
  await db().update(A()).set({
    ...(p.status ? { status: p.status } : {}), ...(p.lastError !== undefined ? { lastError: p.lastError } : {}),
    ...(p.meta ? { meta: { ...cur.meta, ...p.meta } } : {}), lastCheckedAt: new Date(), updatedAt: new Date(),
  }).where(eq(A().id, id));
}

/** Token of an account for one call. Null — nothing to send with (not connected). */
export async function accountToken(a: AccountRef): Promise<string | null> {
  if (a.credentialId) {
    const { readSecret } = await import("../integrations/credentials");
    return readSecret(a.credentialId);
  }
  if (a.connectionId) {
    const [row] = await db().select().from(schema.socialConnections).where(eq(schema.socialConnections.id, a.connectionId));
    if (!row || row.status === "revoked" || !row.tokenCipher) return null;
    const { tokenOf } = await import("../content/publish/connections");
    return tokenOf(row);
  }
  const e = env();
  const B = up(a.business);
  switch (a.channel) {
    case "whatsapp": return e.WHATSAPP_TOKEN ?? null;
    case "instagram": return e[`IG_INBOX_TOKEN_${B}`] ?? null;
    case "telegram": return e[`TG_CLIENT_BOT_${B}`] ?? null;
    default: return null;
  }
}

/** Services a new request of the channel goes to by default (owner's list, 16.12). Keys are shared with the routing of the inbox;
 *  labels: `channels.service.<key>`. */
export const SERVICES: Record<Business, string[]> = {
  homestory: ["order", "cleaning"],
  polar: ["booking", "pass", "tub_rent"],
};
