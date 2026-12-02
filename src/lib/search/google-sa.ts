/**
 * The panel's own Google service account (port of Social Assist `google-service-account.ts`). The JSON key comes from one of two places:
 * the owner uploads the file on «SEO → Подключение Google» (stored encrypted in `integration_credentials`, provider `google_sa`, like every
 * other integration secret), or a FILE on the server whose path is in env `GOOGLE_SERVICE_ACCOUNT_FILE`. The uploaded key wins. It is never in
 * code, chat or logs, and never goes back to the browser (only its public e-mail).
 * The key is parsed with the same parser as the panel's Google Ads credential (`integrations/google/auth`) and signs RS256 JWTs for one scope at a
 * time; access tokens are cached in memory per scope (`accessToken`). Callers get the public e-mail and bearer tokens only.
 */
import { readFile } from "node:fs/promises";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { readSecret } from "@/lib/integrations/credentials";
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
let cached: { source: string; key: SaKey } | null = null;
type Reader = (path: string) => Promise<string>;
let reader: Reader = (p) => readFile(p, "utf8");
/** Tests only: replace the file reader (no key file in the repository, ever). */
export function setSaKeyReader(r: Reader | null) { reader = r ?? ((p) => readFile(p, "utf8")); cached = null; }
export function resetSaCache() { cached = null; }

export const saPath = (): string | null => env().GOOGLE_SERVICE_ACCOUNT_FILE?.trim() || null;

/** The active uploaded key (its row id), if the owner uploaded one. */
async function uploadedKeyId(): Promise<string | null> {
  const t = schema.integrationCredentials;
  const [row] = await db().select({ id: t.id }).from(t).where(and(eq(t.provider, "google_sa"), eq(t.status, "active"))).orderBy(desc(t.createdAt)).limit(1);
  return row?.id ?? null;
}

/** A key is there: uploaded in the panel, or a file path set on the server. */
export async function saConfigured(): Promise<boolean> {
  if (saPath()) return true;
  try { return Boolean(await uploadedKeyId()); } catch { return false; }
}

function parseSa(text: string): SaKey {
  let key: GoogleSecret;
  try { key = parseGoogleSecret(text); } catch { throw new GoogleSaError("KEY_INVALID"); }
  if (key.kind !== "service_account") throw new GoogleSaError("KEY_INVALID");
  return key;
}

/** Checks an uploaded JSON before it is stored: a service-account key or `KEY_INVALID`. Returns the public facts only. */
export function inspectSaKey(text: string): { email: string; projectId: string | null } {
  const k = parseSa(text);
  return { email: k.clientEmail, projectId: k.projectId ?? null };
}

async function loadKey(): Promise<SaKey> {
  const id = await uploadedKeyId().catch(() => null);
  if (id) {
    const source = `db:${id}`;
    if (cached?.source === source) return cached.key;
    let text: string;
    try { text = await readSecret(id); } catch { throw new GoogleSaError("KEY_UNREADABLE"); }
    const key = parseSa(text);
    cached = { source, key };
    return key;
  }
  const path = saPath();
  if (!path) throw new GoogleSaError("NOT_CONFIGURED");
  const source = `file:${path}`;
  if (cached?.source === source) return cached.key;
  let text: string;
  try { text = await reader(path); } catch { throw new GoogleSaError("KEY_UNREADABLE"); }
  const key = parseSa(text);
  cached = { source, key };
  return key;
}

/** The public address the owner adds in Search Console / GA4 / Google Ads, or null while the key is not there. */
export async function serviceAccountEmail(): Promise<string | null> {
  try { return (await loadKey()).clientEmail; } catch { return null; }
}

/** State of the key for the setup page: never the key, only whether it is readable and whose it is. */
export async function serviceAccountState(): Promise<{ configured: boolean; ok: boolean; email: string | null; projectId: string | null; error: SaErrorCode | null }> {
  if (!(await saConfigured())) return { configured: false, ok: false, email: null, projectId: null, error: "NOT_CONFIGURED" };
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
  NOT_CONFIGURED: "Сервисный аккаунт Google не подключён: загрузите файл ключа на шаге 4.",
  KEY_UNREADABLE: "Ключ сервисного аккаунта не читается: загрузите файл ключа заново.",
  KEY_INVALID: "Файл ключа не похож на JSON сервисного аккаунта: скачайте новый ключ (Keys → Add key → JSON).",
  TOKEN_REJECTED: "Google не принял ключ: он удалён, отозван или часы сервера сбились. Создайте новый ключ.",
  UNAVAILABLE: "Google сейчас не отвечает. Повторим позже.",
};
