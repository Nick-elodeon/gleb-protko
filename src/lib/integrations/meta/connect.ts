/**
 * Meta Ads connection (M1-1, MARKETING-PLAN 4.1 steps 5-6). The OWNER types the system user token into the panel (never into a chat):
 *   1. `debug_token`: is it valid, which scopes (`ads_read` is required), when does it expire (0 = never);
 *   2. the list of cabinets the token sees (currency, time zone, business portfolio);
 *   3. the token is saved ONLY through `integrations/credentials` (AES-256-GCM, keyring kid, hint «…a3f9»); a new token replaces the
 *      old one (the old ciphertext is deleted at once);
 *   4. every found cabinet becomes an `ad_accounts` row, disabled until the owner binds it to a business (accounts.ts).
 * The token is decrypted in memory for one call and never logged: every error comes out of `metaCallFull` already scrubbed.
 */
import { and, eq, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { activeCredential, readSecret, revokeCredential, saveCredential, toView, type CredentialView } from "@/lib/integrations/credentials";
import { type Actor } from "@/lib/mutate";
import { BucThrottle, isAuthError } from "@/lib/ads/buc";
import { seedDefaultRules } from "@/lib/ads/binding";
import { metaProvider } from "@/lib/ads/providers/meta";
import type { AdProvider, ProviderAccount, TokenInfo } from "@/lib/ads/providers/types";

export class ConnectError extends Error {
  constructor(message: string, public status = 400) { super(message); this.name = "ConnectError"; }
}

export const REQUIRED_SCOPES = ["ads_read"] as const;
/** Days before expiry when the panel and Telegram warn («доступ закончится через 6 дн»). */
export const EXPIRY_WARN_DAYS = 6;

export type ConnectResult = { credential: CredentialView; token: { scopes: string[]; expiresAt: Date | null; type: string | null }; accounts: ProviderAccount[]; warnings: string[] };

export function tokenWarnings(info: Pick<TokenInfo, "scopes" | "expiresAt">, now = new Date()): string[] {
  const w: string[] = [];
  if (!info.scopes.includes("leads_retrieval")) w.push("Нет права leads_retrieval: заявки из лид-форм Meta подключим позже (M6).");
  if (!info.scopes.includes("ads_management")) w.push("Нет права ads_management: панель только смотрит. Это нормально для режима «только смотреть».");
  if (info.expiresAt) {
    const days = Math.ceil((info.expiresAt.getTime() - now.getTime()) / 86_400_000);
    w.push(`Токен действует до ${info.expiresAt.toISOString().slice(0, 10)} (${days} дн.). Для системного пользователя лучше токен «никогда не истекает».`);
  }
  return w;
}

export function healthOf(info: Pick<TokenInfo, "valid" | "expiresAt">, now = new Date()): "ok" | "expiring" | "broken" {
  if (!info.valid) return "broken";
  if (info.expiresAt && info.expiresAt.getTime() - now.getTime() < EXPIRY_WARN_DAYS * 86_400_000) return "expiring";
  return "ok";
}

export async function connectMetaAds(i: { token: string; actor: Actor; provider?: AdProvider; throttle?: BucThrottle }): Promise<ConnectResult> {
  const token = i.token.trim();
  if (token.length < 20 || /\s/.test(token)) throw new ConnectError("Это не похоже на токен Meta: вставьте его целиком, без пробелов.");
  const provider = i.provider ?? metaProvider;
  const thr = i.throttle ?? new BucThrottle();
  let info: TokenInfo;
  let accounts: ProviderAccount[];
  try {
    info = await provider.inspectToken(token, thr);
    if (!info.valid) throw new ConnectError(info.error ?? "Meta не принимает этот токен: он недействителен, истёк или отозван.");
    const missing = REQUIRED_SCOPES.filter((s) => !info.scopes.includes(s));
    if (missing.length) throw new ConnectError(`У токена нет права ${missing.join(", ")}. Создайте токен системного пользователя с этим правом.`);
    accounts = await provider.listAccounts(token, thr);
  } catch (e) {
    if (e instanceof ConnectError) throw e;
    if (isAuthError(e)) throw new ConnectError("Meta не принимает этот токен: он недействителен, истёк или отозван.");
    throw new ConnectError(`Не удалось проверить токен в Meta: ${e instanceof Error ? e.message.slice(0, 200) : "ошибка сети"}`, 502);
  }
  if (!accounts.length) throw new ConnectError("Токен не видит ни одного рекламного кабинета. Назначьте кабинеты системному пользователю (Настройки компании → Системные пользователи → Назначить активы).");

  const old = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "meta_ads"), ne(schema.integrationCredentials.status, "revoked")));
  const credential = await saveCredential({
    provider: "meta_ads", authMode: "system_user_token", label: "Meta Ads", secret: token, scopes: info.scopes, status: "active", expiresAt: info.expiresAt,
    meta: { appId: info.appId ?? null, tokenType: info.type ?? null, accounts: accounts.length }, actor: i.actor,
  });
  const h = healthOf(info);
  await db().update(schema.integrationCredentials).set({ health: h, healthCheckedAt: new Date() }).where(eq(schema.integrationCredentials.id, credential.id));
  for (const o of old) if (o.id !== credential.id) await revokeCredential(o.id, i.actor);

  await upsertAccounts(accounts, credential.id);
  await seedDefaultRules(i.actor);
  return { credential: { ...credential, health: h }, token: { scopes: info.scopes, expiresAt: info.expiresAt, type: info.type ?? null }, accounts, warnings: tokenWarnings(info) };
}

/** Saves the cabinets the token sees; a binding to a business is never touched. */
async function upsertAccounts(accounts: ProviderAccount[], credentialId: string): Promise<void> {
  const t = schema.adAccounts;
  for (const a of accounts) {
    await db().insert(t).values({ platform: "meta", externalId: a.externalId, name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, credentialId, accessLevel: a.accessLevel ?? null, meta: a.meta })
      .onConflictDoUpdate({ target: [t.platform, t.externalId], set: { name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, credentialId, meta: a.meta, lastError: null } });
  }
}

/** The token cannot be used any more (190): the connection is `broken`, the owner is asked to reconnect (once). */
export async function markCredentialBroken(credentialId: string, reason = "Токен Meta недействителен или отозван."): Promise<void> {
  await db().update(schema.integrationCredentials).set({ status: "broken", health: "broken", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, credentialId));
  await db().update(schema.adAccounts).set({ lastError: reason }).where(eq(schema.adAccounts.credentialId, credentialId));
  // M1-10 type 6 (critical, once a day per cause): the same channel as every other marketing connection failure
  await (await import("@/lib/marketing/notify/send")).sendConnectionFailure({ business: null, platform: "Meta", problem: "token_broken" }).catch(() => undefined);
}

/** Re-check the stored token: scopes, expiry, validity. Warns the owner 6 days ahead and when it died. */
export async function checkMetaCredential(credentialId: string, o: { provider?: AdProvider; throttle?: BucThrottle; now?: Date } = {}): Promise<{ health: "ok" | "expiring" | "broken"; expiresAt: Date | null }> {
  const provider = o.provider ?? metaProvider;
  const now = o.now ?? new Date();
  const token = await readSecret(credentialId);
  let info: TokenInfo;
  try { info = await provider.inspectToken(token, o.throttle ?? new BucThrottle()); } catch (e) {
    if (isAuthError(e)) info = { valid: false, scopes: [], expiresAt: null };
    else throw e;
  }
  const health = healthOf(info, now);
  if (health === "broken") { await markCredentialBroken(credentialId); return { health, expiresAt: null }; }
  await db().update(schema.integrationCredentials).set({ health, healthCheckedAt: now, scopes: info.scopes, expiresAt: info.expiresAt, updatedAt: now }).where(eq(schema.integrationCredentials.id, credentialId));
  // a cabinet assigned to the system user later shows up here, ready to be bound to a business
  try { await upsertAccounts(await provider.listAccounts(token, o.throttle ?? new BucThrottle()), credentialId); } catch { /* the token check itself passed; the list waits for the next check */ }
  if (health === "expiring" && info.expiresAt) {
    const days = Math.max(0, Math.ceil((info.expiresAt.getTime() - now.getTime()) / 86_400_000));
    await (await import("@/lib/marketing/notify/send")).sendConnectionFailure({ business: null, platform: "Meta", problem: "token_expiring", daysLeft: days, now }).catch(() => undefined);
  }
  return { health, expiresAt: info.expiresAt };
}

export const currentMetaCredential = async () => {
  const c = await activeCredential("meta_ads");
  return c ? toView(c) : null;
};
