/**
 * OAuth of Meta (Facebook Pages + Instagram) and Threads, plus Meta's deauthorize / data-deletion callbacks.
 * Everything here is behind the owner (`content.connect`, step-up in the route) and the feature flag; without META_APP_ID /
 * META_APP_SECRET (or THREADS_APP_*) the buttons are disabled with an explanation and the panel works in manual mode.
 * Live check against Meta is a deferred item (Meta app, public HTTPS callback, App Review): the flow is covered with a
 * fake Graph in tests. Found accounts are only STAGED (`pending`); binding to a brand is an explicit action (bindCandidate).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { graphBase, metaCall } from "./meta-http";
import { PUBLISH_SCOPES, saveConnection, revokeConnection, metaUidOf } from "./connections";
import { db, schema } from "@/lib/db";
import { userActor, SYSTEM } from "@/lib/mutate";
import { redact } from "./redact";
import { signState as signStateShared, verifyState as verifyStateShared, stateKey, type SignedState } from "@/lib/integrations/state";

/** `meta_inbox` (0056, «Каналы»): the same Meta login with the messaging permissions — pages and Instagram accounts for the inbox. */
export type OAuthKind = "meta" | "threads" | "meta_inbox";
export const OAUTH_NONCE_COOKIE = "gp_oauth_n";

const threadsApp = () => ({ id: process.env.THREADS_APP_ID, secret: process.env.THREADS_APP_SECRET });
const metaApp = () => ({ id: env().META_APP_ID, secret: env().META_APP_SECRET });

export function oauthStatus(): Record<OAuthKind, { configured: boolean; reason: string | null }> {
  const m = metaApp(), t = threadsApp();
  return {
    meta_inbox: m.id && m.secret ? { configured: true, reason: null } : { configured: false, reason: "Вход через Meta ещё не включён на сервере (приложение Meta). Это настраивает исполнитель." },
    meta: m.id && m.secret ? { configured: true, reason: null } : { configured: false, reason: "Публикацию в Instagram и Facebook ещё не включили на сервере. Это настраивает исполнитель — нажмите «Передать исполнителю»." },
    threads: t.id && t.secret ? { configured: true, reason: null } : { configured: false, reason: "Публикацию в Threads ещё не включили на сервере. Это настраивает исполнитель — нажмите «Передать исполнителю»." },
  };
}
export const redirectUri = () => `${env().APP_URL.replace(/\/$/, "")}/api/integrations/meta/callback`;

export type OAuthState = SignedState<OAuthKind>;
export function signState(s: Omit<OAuthState, "exp" | "n"> & { n?: string; now?: number }): { state: string; nonce: string } {
  return signStateShared<OAuthKind>(s);
}
export function verifyState(state: string, nonce: string | undefined, now = Date.now()): OAuthState | null {
  return verifyStateShared<OAuthKind>(state, nonce, now);
}

export const META_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "instagram_basic", "instagram_content_publish", "instagram_manage_insights", "read_insights"];
export const THREADS_SCOPES = ["threads_basic", "threads_content_publish"];
/** «Каналы»: read and answer Messenger and Instagram Direct of the chosen pages, subscribe the page to the message webhooks. */
export const INBOX_SCOPES = ["pages_show_list", "pages_manage_metadata", "pages_messaging", "instagram_basic", "instagram_manage_messages", "business_management"];

export function authUrl(kind: OAuthKind, state: string): string {
  if (kind === "threads") {
    const u = new URL("https://threads.net/oauth/authorize");
    u.search = new URLSearchParams({ client_id: threadsApp().id ?? "", redirect_uri: redirectUri(), scope: THREADS_SCOPES.join(","), response_type: "code", state }).toString();
    return u.toString();
  }
  const u = new URL(`https://www.facebook.com/${env().META_GRAPH_VERSION}/dialog/oauth`);
  u.search = new URLSearchParams({ client_id: metaApp().id ?? "", redirect_uri: redirectUri(), scope: (kind === "meta_inbox" ? INBOX_SCOPES : META_SCOPES).join(","), response_type: "code", state, auth_type: "rerequest" }).toString();
  return u.toString();
}

export type OAuthResult = { staged: { id: string; channel: string; username: string | null; missing: string[] }[] };

/** Exchange the code, read what the person granted and stage every found account as `pending`. */
export async function completeOAuth(kind: OAuthKind, code: string, st: OAuthState): Promise<OAuthResult> {
  try {
    return kind === "threads" ? await completeThreads(code, st) : await completeMeta(code, st);
  } catch (e) {
    // The message may carry parts of a request; nothing from the exchange reaches the browser unredacted.
    throw new Error(redact(e instanceof Error ? e.message : "Не удалось завершить подключение", [code]).slice(0, 300));
  }
}

async function completeMeta(code: string, st: OAuthState): Promise<OAuthResult> {
  const app = metaApp();
  if (!app.id || !app.secret) throw new Error("Приложение Meta не настроено.");
  const fb = graphBase("facebook");
  const short = await metaCall<{ access_token: string }>(fb, "GET", "oauth/access_token", { client_id: app.id, redirect_uri: redirectUri(), client_secret: app.secret, code }, null);
  const long = await metaCall<{ access_token: string; expires_in?: number }>(fb, "GET", "oauth/access_token", { grant_type: "fb_exchange_token", client_id: app.id, client_secret: app.secret, fb_exchange_token: short.access_token }, null);
  const userToken = long.access_token;
  const me = await metaCall<{ id: string }>(fb, "GET", "me", { fields: "id" }, userToken);
  const dbg = await metaCall<{ data?: { scopes?: string[] } }>(fb, "GET", "debug_token", { input_token: userToken }, `${app.id}|${app.secret}`);
  const granted = dbg.data?.scopes ?? [];
  const pages = await metaCall<{ data?: { id: string; name: string; access_token: string; tasks?: string[]; instagram_business_account?: { id: string; username?: string } }[] }>(
    fb, "GET", "me/accounts", { fields: "id,name,access_token,tasks,instagram_business_account{id,username}", limit: 100 }, userToken);
  const out: OAuthResult["staged"] = [];
  for (const p of pages.data ?? []) {
    // Page tokens taken from a long-lived user token do not expire. Without a content task on the page publishing is not possible.
    const canPost = !p.tasks || p.tasks.some((t) => t === "CREATE_CONTENT" || t === "MANAGE");
    const pageScopes = canPost ? granted : granted.filter((s) => s !== "pages_manage_posts");
    const row = await saveConnection({ business: st.b, channel: "facebook", externalId: p.id, username: p.name, token: p.access_token, expiresAt: null, scopes: pageScopes, metaUid: me.id, connectedBy: st.u }, userActor(st.u));
    out.push({ id: row.id, channel: "facebook", username: p.name, missing: PUBLISH_SCOPES.facebook.filter((s) => !pageScopes.includes(s)) });
    if (p.instagram_business_account) {
      const ig = p.instagram_business_account;
      const igScopes = canPost ? granted : granted.filter((s) => s !== "instagram_content_publish");
      const r = await saveConnection({ business: st.b, channel: "instagram", externalId: ig.id, username: ig.username ?? null, token: p.access_token, expiresAt: null, scopes: igScopes, metaUid: me.id, connectedBy: st.u }, userActor(st.u));
      out.push({ id: r.id, channel: "instagram", username: ig.username ?? null, missing: PUBLISH_SCOPES.instagram.filter((s) => !igScopes.includes(s)) });
    }
  }
  return { staged: out };
}

async function completeThreads(code: string, st: OAuthState): Promise<OAuthResult> {
  const app = threadsApp();
  if (!app.id || !app.secret) throw new Error("Приложение Threads не настроено.");
  const root = "https://graph.threads.net";
  const short = await metaCall<{ access_token: string; user_id?: string | number }>(root, "POST", "oauth/access_token", { client_id: app.id, client_secret: app.secret, grant_type: "authorization_code", redirect_uri: redirectUri(), code }, null);
  const long = await metaCall<{ access_token: string; expires_in?: number }>(root, "GET", "access_token", { grant_type: "th_exchange_token", client_secret: app.secret }, short.access_token);
  const me = await metaCall<{ id: string; username?: string }>(graphBase("threads"), "GET", "me", { fields: "id,username" }, long.access_token);
  const exp = new Date(Date.now() + (long.expires_in ?? 5_184_000) * 1000);
  // The dialog returns no list of granted scopes: we store the requested ones; a refusal shows up in the first health check.
  const row = await saveConnection({ business: st.b, channel: "threads", externalId: me.id, username: me.username ?? null, token: long.access_token, expiresAt: exp, scopes: THREADS_SCOPES, metaUid: me.id, connectedBy: st.u }, userActor(st.u));
  return { staged: [{ id: row.id, channel: "threads", username: me.username ?? null, missing: [] }] };
}

// ------------------------------------------------------------------ deauthorize and data deletion (Meta app settings)

/** `signed_request` of Meta: `<sig>.<payload>` (base64url, HMAC-SHA256 with the app secret). Null when it does not verify. */
export function parseSignedRequest(signed: string, secret: string): { user_id: string } | null {
  const [sig, payload] = signed.split(".");
  if (!sig || !payload || !secret) return null;
  const good = createHmac("sha256", secret).update(payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== good.length || !timingSafeEqual(got, good)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, "base64url").toString()) as { user_id?: string | number; algorithm?: string };
    if (d.algorithm && d.algorithm.toUpperCase() !== "HMAC-SHA256") return null;
    return d.user_id ? { user_id: String(d.user_id) } : null;
  } catch { return null; }
}

/** A person removed the app (or asked to delete data): revoke every account of theirs, token deleted at once. */
export async function revokeByMetaUser(metaUserId: string, reason: string): Promise<{ revoked: number; code: string }> {
  const rows = await db().select().from(schema.socialConnections);
  let n = 0;
  for (const r of rows) {
    if (metaUidOf(r) !== metaUserId || r.status === "revoked") continue;
    await revokeConnection(r.id, SYSTEM, reason);
    n++;
  }
  const code = createHmac("sha256", stateKey()).update(`del:${metaUserId}`).digest("hex").slice(0, 16);
  return { revoked: n, code };
}
/** The status link Meta shows the person: the public page /data-deletion (instructions plus the status of this confirmation code). */
export const deletionStatusUrl = (code: string) => `${env().APP_URL.replace(/\/$/, "")}/data-deletion?code=${code}&lang=en`;
export const appSecretForCallbacks = () => metaApp().secret ?? "";

// ------------------------------------------------------------------ discovery through the Meta Ads system user token

/**
 * The system user token (saved in «Маркетинг → Подключения», never shown) already carries pages_* and instagram_* scopes. Its
 * `me/accounts` lists the Pages assigned to that system user with their Page tokens (which do not expire) and the linked Instagram
 * business accounts. Every found account is only STAGED (`pending`), exactly like the OAuth road; binding stays an owner action.
 * No Facebook Login, no personal token: the connection survives a person leaving the business.
 */
export async function stageFromAdsToken(business: "polar" | "homestory", userId: string): Promise<OAuthResult & { note: string | null }> {
  const { activeCredential, readSecret } = await import("@/lib/integrations/credentials");
  const cred = await activeCredential("meta_ads");
  if (!cred) throw new Error("Сначала подключите токен Meta в «Маркетинг → Подключения».");
  const token = await readSecret(cred.id);
  try {
    const fb = graphBase("facebook");
    const app = metaApp();
    const inspector = app.id && app.secret ? `${app.id}|${app.secret}` : token;
    const dbg = await metaCall<{ data?: { scopes?: string[]; user_id?: string } }>(fb, "GET", "debug_token", { input_token: token }, inspector);
    const granted = dbg.data?.scopes ?? [];
    const pages = await metaCall<{ data?: { id: string; name: string; access_token?: string; tasks?: string[]; instagram_business_account?: { id: string; username?: string } }[] }>(
      fb, "GET", "me/accounts", { fields: "id,name,access_token,tasks,instagram_business_account{id,username}", limit: 100 }, token);
    const list = pages.data ?? [];
    if (list.length === 0) {
      return { staged: [], note: "Токен рекламы не видит ни одной Страницы. В Meta Business: Настройки компании → Системные пользователи → GP_ADS_READER → «Назначить ресурсы» → Страницы Polar и HomeStory (полный доступ), затем нажмите кнопку ещё раз." };
    }
    const out: OAuthResult["staged"] = [];
    for (const p of list) {
      if (!p.access_token) continue;
      const canPost = !p.tasks || p.tasks.some((t) => t === "CREATE_CONTENT" || t === "MANAGE");
      const pageScopes = canPost ? granted : granted.filter((s) => s !== "pages_manage_posts");
      const row = await saveConnection({ business, channel: "facebook", externalId: p.id, username: p.name, token: p.access_token, expiresAt: null, scopes: pageScopes, metaUid: dbg.data?.user_id ?? null, connectedBy: userId }, userActor(userId));
      out.push({ id: row.id, channel: "facebook", username: p.name, missing: PUBLISH_SCOPES.facebook.filter((s) => !pageScopes.includes(s)) });
      if (p.instagram_business_account) {
        const ig = p.instagram_business_account;
        const igScopes = canPost ? granted : granted.filter((s) => s !== "instagram_content_publish");
        const r = await saveConnection({ business, channel: "instagram", externalId: ig.id, username: ig.username ?? null, token: p.access_token, expiresAt: null, scopes: igScopes, metaUid: dbg.data?.user_id ?? null, connectedBy: userId }, userActor(userId));
        out.push({ id: r.id, channel: "instagram", username: ig.username ?? null, missing: PUBLISH_SCOPES.instagram.filter((s) => !igScopes.includes(s)) });
      }
    }
    return { staged: out, note: null };
  } catch (e) {
    throw new Error(redact(e instanceof Error ? e.message : "Не удалось прочитать Страницы", [token]).slice(0, 300));
  }
}
