/**
 * The panel's own Google service account (port of Social Assist `google-service-account.ts`). The JSON key lives in a FILE on the server; env
 * `GOOGLE_SERVICE_ACCOUNT_FILE` holds only its path (the owner/executor puts the file there; it is never in code, chat, logs or the database).
 * The key is parsed with the same parser as the panel's Google Ads credential (`integrations/google/auth`) and signs RS256 JWTs for one scope at a
 * time; access tokens are cached in memory per scope (`accessToken`). Callers get the public e-mail and bearer tokens only.
 */
import { readFile } from "node:fs/promises";
import { env } from "@/lib/env";
import { accessToken, parseGoogleSecret, type GoogleSecret } from "@/lib/integrations/google/auth";
import { GoogleAdsError } from "@/lib/integrations/google/errors";

export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
export const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
export { ADS_SCOPE } from "@/lib/integrations/google/auth";

export type SaErrorCode = "NOT_CONFIGURED" | "KEY_UNREADABLE" | "KEY_INVALID" | "TOKEN_REJECTED" | "UNAVAILABLE";
export class GoogleSaError extends Error {
  constructor(public code: SaErrorCode, message?: string) { super(message ?? code); this.name = "GoogleSaError"; }
}

type SaKey = Extract<GoogleSecret, { kind: "service_account" }>;
let cached: { path: string; key: SaKey } | null = null;
type Reader = (path: string) => Promise<string>;
let reader: Reader = (p) => readFile(p, "utf8");
/** Tests only: replace the file reader (no key file in the repository, ever). */
export function setSaKeyReader(r: Reader | null) { reader = r ?? ((p) => readFile(p, "utf8")); cached = null; }
export function resetSaCache() { cached = null; }

export const saPath = (): string | null => env().GOOGLE_SERVICE_ACCOUNT_FILE?.trim() || null;
export const saConfigured = (): boolean => Boolean(saPath());

async function loadKey(): Promise<SaKey> {
  const path = saPath();
  if (!path) throw new GoogleSaError("NOT_CONFIGURED");
  if (cached?.path === path) return cached.key;
  let text: string;
  try { text = await reader(path); } catch { throw new GoogleSaError("KEY_UNREADABLE"); }
  let key: GoogleSecret;
  try { key = parseGoogleSecret(text); } catch { throw new GoogleSaError("KEY_INVALID"); }
  if (key.kind !== "service_account") throw new GoogleSaError("KEY_INVALID");
  cached = { path, key };
  return key;
}

/** The public address the owner adds in Search Console / GA4 / Google Ads, or null while the key is not there. */
export async function serviceAccountEmail(): Promise<string | null> {
  try { return (await loadKey()).clientEmail; } catch { return null; }
}

/** State of the key for the setup page: never the key, only whether it is readable and whose it is. */
export async function serviceAccountState(): Promise<{ configured: boolean; ok: boolean; email: string | null; projectId: string | null; error: SaErrorCode | null }> {
  if (!saConfigured()) return { configured: false, ok: false, email: null, projectId: null, error: "NOT_CONFIGURED" };
  try { const k = await loadKey(); return { configured: true, ok: true, email: k.clientEmail, projectId: k.projectId, error: null }; }
  catch (e) { return { configured: true, ok: false, email: null, projectId: null, error: e instanceof GoogleSaError ? e.code : "UNAVAILABLE" }; }
}

/** A bearer token for one scope (cached ~50 min by `accessToken`). */
export async function saToken(scope: string, o: { fresh?: boolean; now?: number } = {}): Promise<string> {
  const key = await loadKey();
  try { return await accessToken(key, { scope, fresh: o.fresh, now: o.now }); }
  catch (e) {
    if (e instanceof GoogleAdsError) throw new GoogleSaError(e.status === 401 || e.status === 400 ? "TOKEN_REJECTED" : "UNAVAILABLE", e.message);
    throw new GoogleSaError("UNAVAILABLE");
  }
}

/** The developer token of the service-account path, if the owner set one (never shown anywhere). */
export async function saDeveloperToken(): Promise<string | null> {
  const fromEnv = env().GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try { return (await loadKey()).developerToken; } catch { return null; }
}

export const SA_ERROR_TEXT: Record<SaErrorCode, string> = {
  NOT_CONFIGURED: "Сервисный аккаунт Google не подключён: файл ключа на сервере не указан.",
  KEY_UNREADABLE: "Файл ключа сервисного аккаунта не найден или не читается на сервере.",
  KEY_INVALID: "Файл ключа не похож на JSON сервисного аккаунта: скачайте новый ключ (Keys → Add key → JSON).",
  TOKEN_REJECTED: "Google не принял ключ: он удалён, отозван или часы сервера сбились. Создайте новый ключ.",
  UNAVAILABLE: "Google сейчас не отвечает. Повторим позже.",
};
