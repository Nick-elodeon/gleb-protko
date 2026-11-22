/**
 * The Altegio connection of Polar (0029). The OWNER enters in «Настройки → Подключения → Altegio (Polar)» the partner key, the location id and
 * the login and password of Altegio. The server exchanges login + password for the user key (`POST /auth`) and stores ONLY the partner key and the
 * user key, encrypted (`integration_credentials`, provider `altegio`). The password is never stored, never logged, never returned: it lives in
 * the memory of one request.
 *
 * Every reader of the keys goes through `altegioCreds()`: the database first, the environment (`ALTEGIO_*`) as the fallback.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { activeCredential, readSecret, revokeCredential, saveCredential, toView, type CredentialView } from "@/lib/integrations/credentials";
import { ConnectError } from "@/lib/integrations/meta/connect";
import type { Actor } from "@/lib/mutate";
import { t } from "@/i18n";
import { AltegioError, altegioCall, type AltegioAuth } from "./client";
import { errWords } from "./words";

export const DEFAULT_LOCATION_ID = "1359921";

export type AltegioCreds = AltegioAuth & { source: "db" | "env"; credentialId: string | null; chainId: string | null };
type Secret = { partner: string; user: string };

/** The keys of Altegio for one call: the active connection, else the environment. Null when neither is set. */
export async function altegioCreds(): Promise<AltegioCreds | null> {
  const e = env();
  const c = await activeCredential("altegio").catch(() => null);
  if (c) {
    try {
      const s = JSON.parse(await readSecret(c.id)) as Secret;
      const m = c.meta as { companyId?: string; chainId?: string | null };
      if (s.partner && m.companyId) return { partnerToken: s.partner, userToken: s.user || null, companyId: String(m.companyId), baseUrl: e.ALTEGIO_BASE_URL, source: "db", credentialId: c.id, chainId: m.chainId ?? null };
    } catch { /* unreadable: the fallback below */ }
  }
  if (e.ALTEGIO_PARTNER_TOKEN && e.ALTEGIO_COMPANY_ID) {
    return { partnerToken: e.ALTEGIO_PARTNER_TOKEN, userToken: e.ALTEGIO_USER_TOKEN ?? null, companyId: e.ALTEGIO_COMPANY_ID, baseUrl: e.ALTEGIO_BASE_URL, source: "env", credentialId: null, chainId: null };
  }
  return null;
}

/** Connected = a partner key and a location (from the connection or the environment). Clients, money and loyalty also need the user key. */
export async function altegioConfigured(): Promise<boolean> {
  return Boolean(await altegioCreds().catch(() => null));
}

/** The location id the webhook must carry (connection first, then the environment). */
export async function altegioCompanyId(): Promise<string | null> {
  return (await altegioCreds())?.companyId ?? env().ALTEGIO_COMPANY_ID ?? null;
}

type Location = { id?: number; title?: string; main_group_id?: number; main_group?: { id?: number; title?: string }; timezone_name?: string };

/** A light request that proves the keys work: the location card. */
async function probe(a: AltegioAuth): Promise<Location> {
  const r = await altegioCall<Location>(a, "GET", `/locations/${encodeURIComponent(a.companyId)}`);
  return r.data ?? {};
}

const errText = (e: unknown): string => errWords(e instanceof AltegioError ? e.code : "network");

export type ConnectAltegioInput = { partnerToken: string; companyId?: string; login: string; password: string; actor: Actor };

export async function connectAltegio(i: ConnectAltegioInput): Promise<{ credential: CredentialView; locationTitle: string }> {
  const partner = i.partnerToken.trim(), login = i.login.trim(), companyId = (i.companyId ?? DEFAULT_LOCATION_ID).trim() || DEFAULT_LOCATION_ID;
  // the password is read once, never trimmed into a copy that lives longer than this call
  if (partner.length < 8) throw new ConnectError(t("altegio.err.partnerShort"));
  if (!/^\d{1,12}$/.test(companyId)) throw new ConnectError(t("altegio.err.companyId"));
  if (login.length < 3 || !i.password) throw new ConnectError(t("altegio.err.loginEmpty"));
  const base = env().ALTEGIO_BASE_URL;
  let userToken = "";
  try {
    const r = await altegioCall<{ user_token?: string }>({ partnerToken: partner, companyId, baseUrl: base }, "POST", "/auth", { body: { login, password: i.password } });
    userToken = r.data?.user_token ?? "";
  } catch (e) {
    if (e instanceof AltegioError && (e.code === "auth" || e.code === "forbidden" || e.code === "not_found" || e.code === "bad")) throw new ConnectError(t("altegio.err.loginWrong"));
    throw new ConnectError(errText(e), 502);
  }
  if (!userToken) throw new ConnectError(t("altegio.err.loginWrong"));
  let loc: Location;
  try { loc = await probe({ partnerToken: partner, userToken, companyId, baseUrl: base }); }
  catch (e) { throw new ConnectError(e instanceof AltegioError && (e.code === "forbidden" || e.code === "not_found") ? t("altegio.err.location") : errText(e), 400); }
  const old = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "altegio"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  const chainId = loc.main_group_id ?? loc.main_group?.id ?? null;
  const credential = await saveCredential({
    provider: "altegio", business: "polar", authMode: "api_login", label: (loc.title ?? "").slice(0, 120), status: "active",
    secret: JSON.stringify({ partner, user: userToken } satisfies Secret),
    // non-secret facts only: no login (a phone or an e-mail), no password, no keys
    meta: { companyId, chainId: chainId ? String(chainId) : null, locationTitle: (loc.title ?? "").slice(0, 120), timezone: loc.timezone_name ?? null },
    actor: i.actor,
  });
  await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: new Date() }).where(eq(schema.integrationCredentials.id, credential.id));
  for (const o of old) if (o.id !== credential.id) await revokeCredential(o.id, i.actor);
  return { credential: { ...credential, health: "ok" }, locationTitle: loc.title ?? "" };
}

/** «Проверить»: the location card with the stored keys. Marks the connection ok / broken. */
export async function checkAltegio(): Promise<{ ok: boolean; message: string; locationTitle?: string }> {
  const c = await altegioCreds();
  if (!c) return { ok: false, message: t("altegio.err.notConnected") };
  try {
    const loc = await probe(c);
    if (c.credentialId) await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, c.credentialId));
    return { ok: true, message: t("altegio.check.ok", { title: loc.title ?? c.companyId }), locationTitle: loc.title };
  } catch (e) {
    if (c.credentialId && e instanceof AltegioError && (e.code === "auth" || e.code === "forbidden")) {
      await db().update(schema.integrationCredentials).set({ health: "broken", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, c.credentialId));
    }
    return { ok: false, message: errText(e) };
  }
}

export async function disconnectAltegio(actor: Actor): Promise<number> {
  const rows = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "altegio"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  for (const r of rows) await revokeCredential(r.id, actor);
  return rows.length;
}

export async function altegioConnectionView(): Promise<{ credential: CredentialView | null; source: "db" | "env" | null; companyId: string | null }> {
  const c = await activeCredential("altegio");
  if (c) return { credential: toView(c), source: "db", companyId: String((c.meta as { companyId?: string }).companyId ?? "") || null };
  const e = env();
  return { credential: null, source: e.ALTEGIO_PARTNER_TOKEN && e.ALTEGIO_COMPANY_ID ? "env" : null, companyId: e.ALTEGIO_COMPANY_ID ?? null };
}
