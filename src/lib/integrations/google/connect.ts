/**
 * Google Ads connection (M2-1, MARKETING-PLAN 4.2). The OWNER pastes the JSON key of a service account (or, as a fallback, an
 * `authorized_user` JSON) into the panel, never into a chat:
 *   1. the key is parsed (never echoed back) and exchanged for an access token — a wrong key is explained here, nothing is stored;
 *   2. `listAccessibleCustomers` + one `customer` query per account: currency, time zone, manager or not, test or production;
 *   3. ACCESS LEVEL check: a production account that answers `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` means the Cloud project is
 *      still on Test — the owner gets the exact next step (apply for Explorer), nothing is saved;
 *   4. the key is saved ONLY through `integrations/credentials` (AES-256-GCM, hint «…a3f9»); the old Google key is revoked at once;
 *   5. every found account becomes an `ad_accounts` row (disabled until the owner binds it to a business, `accounts.ts`).
 * Single advertiser: one active Google credential, our own Cloud project, no shared developer token, no relay endpoint (`11` §8).
 * The developer token is OPTIONAL (Google ignores it since 09.09.2026); if the advertiser has one it is stored inside the same secret.
 */
import { and, eq, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { activeCredential, readSecret, revokeCredential, saveCredential, toView, type CredentialView } from "@/lib/integrations/credentials";
import type { Actor } from "@/lib/mutate";
import { seedDefaultRules } from "@/lib/ads/binding";
import { googleProvider, type GoogleAdsProvider } from "@/lib/ads/providers/google";
import { GoogleOps, opsLimitFor, type GoogleTier } from "@/lib/ads/providers/google-api";
import type { ProviderAccount } from "@/lib/ads/providers/types";
import { accessToken, digits, GoogleSecretInvalid, parseGoogleSecret, serializeSecret, type GoogleSecret } from "./auth";
import { GoogleAdsError, isAuthFailure, isProductionAccessError } from "./errors";
import { ConnectError } from "../meta/connect";

export const OAUTH_TESTING_DAYS = 7;
export type ConnectInput = {
  /** The text the owner pasted: JSON of a service account or `authorized_user`. */
  secretText: string;
  /** Manager (MCC) account id, if the key reaches the accounts through it. */
  loginCustomerId?: string | null;
  /** Restrict to these customer ids (10 digits); empty = every enabled account found. */
  customerIds?: string[];
  tier?: GoogleTier;
  developerToken?: string | null;
  /** OAuth only: is the consent screen in Production? (in Testing a refresh token lives 7 days) */
  consentInProduction?: boolean;
  actor: Actor;
  provider?: GoogleAdsProvider;
  ops?: GoogleOps;
  now?: Date;
};
export type ConnectResult = { credential: CredentialView; accounts: ProviderAccount[]; warnings: string[]; accessLevel: "production" | "test" };

const wrap = (e: unknown): never => {
  if (e instanceof ConnectError) throw e;
  if (e instanceof GoogleSecretInvalid) throw new ConnectError(e.message);
  if (isProductionAccessError(e)) throw new ConnectError((e as GoogleAdsError).message);
  if (isAuthFailure(e)) throw new ConnectError((e as GoogleAdsError).message);
  if (e instanceof GoogleAdsError) throw new ConnectError(e.message, e.status >= 500 || e.status === 0 ? 502 : 400);
  throw new ConnectError(`Не удалось проверить доступ в Google: ${e instanceof Error ? e.message.slice(0, 200) : "ошибка сети"}`, 502);
};

export function connectWarnings(secret: GoogleSecret, accounts: ProviderAccount[], o: { consentInProduction?: boolean; loginCustomerId?: string | null } = {}): string[] {
  const w: string[] = [];
  if (secret.kind === "oauth" && !o.consentInProduction) w.push(`Вход через пользователя: пока экран согласия в статусе Testing, доступ слетает через ${OAUTH_TESTING_DAYS} дней. Переведите приложение в Production или перейдите на сервисный аккаунт.`);
  if (accounts.some((a) => a.accessLevel === "test")) w.push("Среди аккаунтов есть тестовые: боевые данные из них не придут.");
  w.push("Проверьте в каждом аккаунте Google Ads: «Рекомендации → Автоприменение» выключено, автопометка (auto-tagging) включена.");
  if (secret.kind === "service_account") w.push("Права доступа сервисного аккаунта в Google Ads: «Только чтение». Панель ничего не меняет в кабинете.");
  return w;
}

export async function connectGoogleAds(i: ConnectInput): Promise<ConnectResult> {
  if (!i.secretText || i.secretText.length > 20_000) throw new ConnectError("Вставьте JSON-ключ целиком.");
  let secret: GoogleSecret;
  try { secret = parseGoogleSecret(i.secretText); } catch (e) { return wrap(e); }
  const dev = (i.developerToken ?? "").trim();
  if (dev && !/^[A-Za-z0-9_-]{15,40}$/.test(dev)) throw new ConnectError("Токен разработчика выглядит неверно (поле можно оставить пустым).");
  if (dev) secret = { ...secret, developerToken: dev };
  const provider = i.provider ?? googleProvider;
  const tier: GoogleTier = i.tier === "basic" ? "basic" : "explorer";
  const ops = i.ops ?? new GoogleOps({ limit: opsLimitFor(tier) });
  const login = i.loginCustomerId ? digits(i.loginCustomerId) : null;
  if (i.loginCustomerId && login!.length !== 10) throw new ConnectError("Управляющий аккаунт: Customer ID из 10 цифр.");
  const wanted = new Set((i.customerIds ?? []).map(digits).filter(Boolean));
  for (const w of wanted) if (w.length !== 10) throw new ConnectError(`Customer ID «${w}»: нужно 10 цифр.`);

  let accounts: ProviderAccount[];
  try {
    const token = await accessToken(secret, { now: i.now?.getTime(), fresh: true });
    const info = await provider.inspectToken(token, ops, { loginCustomerId: login, developerToken: secret.developerToken });
    if (!info.valid) throw new ConnectError(info.error ?? "Google не принимает этот ключ.");
    accounts = await provider.listAccounts(token, ops, { loginCustomerId: login, developerToken: secret.developerToken });
  } catch (e) { return wrap(e); }
  if (wanted.size) accounts = accounts.filter((a) => wanted.has(a.externalId));
  accounts = accounts.filter((a) => a.status !== "closed");
  if (!accounts.length) throw new ConnectError(
    wanted.size ? "Среди найденных аккаунтов нет указанных Customer ID. Проверьте, что e-mail сервисного аккаунта добавлен в нужный аккаунт Google Ads."
      : "Ключ не видит ни одного аккаунта Google Ads. Добавьте e-mail сервисного аккаунта в «Администрирование → Доступ и безопасность» аккаунта (роль «Только чтение»); если аккаунты под управляющим (MCC), укажите его ID.");

  // access level: a production account that the project may read proves Explorer or better; only test accounts → not enough for real data
  const production = accounts.filter((a) => a.accessLevel === "production");
  const accessLevel: "production" | "test" = production.length ? "production" : "test";

  const old = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "google_ads"), ne(schema.integrationCredentials.status, "revoked")));
  const now = i.now ?? new Date();
  const expires = secret.kind === "oauth" && !i.consentInProduction ? new Date(now.getTime() + OAUTH_TESTING_DAYS * 86_400_000) : null;
  const credential = await saveCredential({
    provider: "google_ads", authMode: secret.kind === "service_account" ? "service_account" : "oauth_refresh", label: "Google Ads", secret: serializeSecret(secret), scopes: ["adwords"], status: "active", expiresAt: expires,
    meta: {
      authKind: secret.kind, clientEmail: secret.kind === "service_account" ? secret.clientEmail : null, projectId: secret.kind === "service_account" ? secret.projectId : null,
      loginCustomerId: login, tier, accessLevel, accounts: accounts.length, hasDeveloperToken: Boolean(secret.developerToken),
    },
    actor: i.actor,
  });
  await db().update(schema.integrationCredentials).set({ health: expires ? "expiring" : "ok", healthCheckedAt: now }).where(eq(schema.integrationCredentials.id, credential.id));
  for (const o of old) if (o.id !== credential.id) await revokeCredential(o.id, i.actor);
  for (const a of accounts) {
    const t = schema.adAccounts;
    const loginFor = (a.meta.loginCustomerId as string | null) ?? login;
    await db().insert(t).values({ platform: "google", externalId: a.externalId, loginCustomerId: loginFor, name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, credentialId: credential.id, accessLevel: a.accessLevel ?? null, meta: a.meta })
      .onConflictDoUpdate({ target: [t.platform, t.externalId], set: { loginCustomerId: loginFor, name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, credentialId: credential.id, accessLevel: a.accessLevel ?? null, meta: a.meta, lastError: null } });
  }
  await seedDefaultRules(i.actor);
  return { credential: { ...credential, health: expires ? "expiring" : "ok" }, accounts, warnings: connectWarnings(secret, accounts, { consentInProduction: i.consentInProduction, loginCustomerId: login }), accessLevel };
}

/** Re-check the stored key: does the API answer? Marks the connection `broken` (and tells the owner once) when Google refuses it. */
export async function checkGoogleCredential(credentialId: string, o: { provider?: GoogleAdsProvider; ops?: GoogleOps; now?: Date } = {}): Promise<{ health: "ok" | "expiring" | "broken"; message: string | null }> {
  const provider = o.provider ?? googleProvider;
  const now = o.now ?? new Date();
  const secret = parseGoogleSecret(await readSecret(credentialId));
  const [cred] = await db().select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.id, credentialId));
  try {
    const token = await accessToken(secret, { now: now.getTime(), fresh: true });
    const info = await provider.inspectToken(token, o.ops ?? new GoogleOps(), { developerToken: secret.developerToken });
    if (!info.valid) throw new GoogleAdsError(info.error ?? "Доступ недействителен.", "UNAUTHENTICATED", 401);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Доступ Google недействителен.";
    if (isAuthFailure(e)) { const { markGoogleBroken } = await import("@/lib/ads/sync/google"); await markGoogleBroken(credentialId, msg); return { health: "broken", message: msg }; }
    throw e;
  }
  const expiring = cred?.expiresAt && cred.expiresAt.getTime() - now.getTime() < 2 * 86_400_000;
  const health = expiring ? "expiring" : "ok";
  await db().update(schema.integrationCredentials).set({ health, healthCheckedAt: now, updatedAt: now }).where(eq(schema.integrationCredentials.id, credentialId));
  return { health, message: expiring ? "Вход через пользователя скоро истечёт (экран согласия в Testing)." : null };
}

export const currentGoogleCredential = async () => {
  const c = await activeCredential("google_ads");
  return c ? toView(c) : null;
};
