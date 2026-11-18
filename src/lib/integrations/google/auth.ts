/**
 * Google credentials of the advertiser (M2-1). Two ways in, both stored ONLY through `integrations/credentials` (AES-GCM):
 *   service_account   the JSON key of a service account (`"type": "service_account"`): signs a JWT (RS256) → access token;
 *   oauth_refresh     fallback: `authorized_user` JSON (client_id, client_secret, refresh_token); the consent screen must be in Production.
 * The optional `developer_token` (the advertiser's OWN; since 09.09.2026 Google ignores it) rides in the same secret. The access
 * token lives in memory for 50 minutes and is never written anywhere. The token endpoint is a constant: the `token_uri` of a pasted
 * JSON is ignored (no SSRF through a crafted key file). Single advertiser: no shared token of ours exists, none is read from env.
 */
import { createHash, createSign } from "node:crypto";
import { IntegrationHttpError, jsonCall } from "../http";
import { codeOf, explain, GoogleAdsError } from "./errors";

export const ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
/** M6-5: Data Manager API (`events:ingest`). */
export const DATAMANAGER_SCOPE = "https://www.googleapis.com/auth/datamanager";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type GoogleSecret =
  | { kind: "service_account"; clientEmail: string; privateKey: string; projectId: string | null; privateKeyId: string | null; developerToken: string | null }
  | { kind: "oauth"; clientId: string; clientSecret: string; refreshToken: string; developerToken: string | null };

export class GoogleSecretInvalid extends Error {
  constructor(message: string) { super(message); this.name = "GoogleSecretInvalid"; }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Parse the text the owner pasted. Never echoes any part of the key back in a message. */
export function parseGoogleSecret(text: string): GoogleSecret {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text) as Record<string, unknown>; } catch { throw new GoogleSecretInvalid("Это не JSON-ключ: откройте скачанный файл как текст и вставьте его целиком."); }
  if (!j || typeof j !== "object") throw new GoogleSecretInvalid("Это не JSON-ключ Google.");
  const dev = str(j.developer_token) || null;
  if (j.type === "service_account") {
    const email = str(j.client_email), key = str(j.private_key);
    if (!email.includes("@") || !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key)) throw new GoogleSecretInvalid("В ключе сервисного аккаунта нет client_email или private_key: скачайте новый JSON (IAM → Service Accounts → Keys → Add key → JSON).");
    return { kind: "service_account", clientEmail: email, privateKey: key, projectId: str(j.project_id) || null, privateKeyId: str(j.private_key_id) || null, developerToken: dev };
  }
  if (j.type === "authorized_user" || (j.refresh_token && j.client_id)) {
    const id = str(j.client_id), secret = str(j.client_secret), refresh = str(j.refresh_token);
    if (!id || !secret || !refresh) throw new GoogleSecretInvalid("Для входа через пользователя нужны client_id, client_secret и refresh_token.");
    return { kind: "oauth", clientId: id, clientSecret: secret, refreshToken: refresh, developerToken: dev };
  }
  throw new GoogleSecretInvalid("Не узнаю формат: нужен JSON сервисного аккаунта (type: service_account) или authorized_user.");
}

/** The text that is stored (a developer token typed in a separate field is merged in). */
export function serializeSecret(s: GoogleSecret): string {
  return s.kind === "service_account"
    ? JSON.stringify({ type: "service_account", client_email: s.clientEmail, private_key: s.privateKey, project_id: s.projectId, private_key_id: s.privateKeyId, ...(s.developerToken ? { developer_token: s.developerToken } : {}) })
    : JSON.stringify({ type: "authorized_user", client_id: s.clientId, client_secret: s.clientSecret, refresh_token: s.refreshToken, ...(s.developerToken ? { developer_token: s.developerToken } : {}) });
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signJwt(s: Extract<GoogleSecret, { kind: "service_account" }>, nowSec: number, scope: string = ADS_SCOPE): string {
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", ...(s.privateKeyId ? { kid: s.privateKeyId } : {}) }));
  const claims = b64u(JSON.stringify({ iss: s.clientEmail, scope, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const sign = createSign("RSA-SHA256");
  sign.update(`${head}.${claims}`);
  try { return `${head}.${claims}.${sign.sign(s.privateKey).toString("base64url")}`; } catch { throw new GoogleSecretInvalid("Закрытый ключ нельзя прочитать: скачайте новый JSON-ключ."); }
}

const cache = new Map<string, { token: string; expiresAt: number }>();
export const clearTokenCache = () => cache.clear();
export const TOKEN_TTL_MS = 50 * 60_000;

const cacheKey = (s: GoogleSecret, scope = ADS_SCOPE) => createHash("sha256").update(`${scope === ADS_SCOPE ? "" : `${scope}|`}${s.kind === "service_account" ? `sa:${s.clientEmail}:${s.privateKeyId ?? s.privateKey.slice(-40)}` : `u:${s.clientId}:${s.refreshToken.slice(-12)}`}`).digest("hex");

/** Access token for one run. The error text says what to do; it never contains the key. */
export async function accessToken(s: GoogleSecret, o: { now?: number; fresh?: boolean; scope?: string } = {}): Promise<string> {
  const now = o.now ?? Date.now();
  const scope = o.scope ?? ADS_SCOPE;
  const k = cacheKey(s, scope);
  const hit = cache.get(k);
  if (!o.fresh && hit && hit.expiresAt > now) return hit.token;
  const form = new URLSearchParams();
  let secrets: (string | null)[];
  if (s.kind === "service_account") {
    const jwt = signJwt(s, Math.floor(now / 1000), scope);
    form.set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"); form.set("assertion", jwt);
    secrets = [s.privateKey, jwt, s.developerToken];
  } else {
    form.set("grant_type", "refresh_token"); form.set("client_id", s.clientId); form.set("client_secret", s.clientSecret); form.set("refresh_token", s.refreshToken);
    secrets = [s.clientSecret, s.refreshToken, s.developerToken];
  }
  try {
    const r = await jsonCall<{ access_token?: string; expires_in?: number }>({ method: "POST", url: TOKEN_URL, form, secrets, timeoutMs: 20_000 });
    if (!r.access_token) throw new GoogleAdsError("Google не выдал токен доступа.", null, 502);
    cache.set(k, { token: r.access_token, expiresAt: now + Math.min(TOKEN_TTL_MS, Math.max(60_000, (r.expires_in ?? 3600) * 1000 - 600_000)) });
    return r.access_token;
  } catch (e) {
    if (e instanceof IntegrationHttpError) {
      const b = e.body as { error?: string } | undefined;
      const code = typeof b?.error === "string" ? b.error : codeOf(e.body);
      throw new GoogleAdsError(explain(code, e.status, e.message), code, e.status === 400 || e.status === 401 ? 401 : e.status, e.transient);
    }
    throw e;
  }
}

/** Headers of an Ads API call. `developer-token` only when the advertiser has one; `login-customer-id` only for a manager account. */
export function adsHeaders(token: string, o: { loginCustomerId?: string | null; developerToken?: string | null } = {}): Record<string, string> {
  const h: Record<string, string> = { authorization: `Bearer ${token}` };
  if (o.developerToken) h["developer-token"] = o.developerToken;
  const l = (o.loginCustomerId ?? "").replace(/\D/g, "");
  if (l) h["login-customer-id"] = l;
  return h;
}

export const digits = (v: string) => v.replace(/\D/g, "");
export const dashed = (id: string) => (digits(id).length === 10 ? digits(id).replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3") : id);
