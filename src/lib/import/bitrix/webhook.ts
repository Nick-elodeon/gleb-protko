/**
 * Входящий вебхук Bitrix24 для выгрузки («Настройки → Переезд»): владелец вставляет адрес `https://портал.bitrix24.ru/rest/<номер>/<ключ>/` сам.
 * Адрес целиком — секрет: лежит только шифротекстом (`integration_credentials`, provider `bitrix`), расшифровывается в памяти на один прогон,
 * не пишется в журнал и не возвращается браузеру (наружу — «портал/rest/1/••••ab12»).
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { activeCredential, readSecret, revokeCredential, saveCredential } from "@/lib/integrations/credentials";
import { ConnectError } from "@/lib/integrations/meta/connect";
import type { Actor } from "@/lib/mutate";
import { t } from "@/i18n";
import { BitrixAuthError, BitrixError, BitrixRest, WebhookUrlError, maskWebhook, parseWebhookUrl, type ParsedWebhook, type RestOptions } from "./rest";

/** Права вебхука, без которых часть выгрузки не получится. */
export const NEEDED_SCOPES = ["crm", "user", "imopenlines", "disk"] as const;

export type WebhookView = {
  connected: boolean;
  /** `портал/rest/1/••••ab12` — ключа здесь нет */
  masked: string | null;
  host: string | null;
  scopes: string[];
  missing: string[];
  checkedAt: string | null;
  health: string | null;
};
export const NO_WEBHOOK: WebhookView = { connected: false, masked: null, host: null, scopes: [], missing: [], checkedAt: null, health: null };

type Net = Pick<RestOptions, "fetch" | "sleep" | "now" | "minIntervalMs">;

/** Адрес вебхука для одного прогона; null — не подключён. Бросает `CredentialUnreadable`, если ключ шифрования сменился. */
export async function readWebhook(): Promise<(ParsedWebhook & { credentialId: string }) | null> {
  const c = await activeCredential("bitrix");
  if (!c) return null;
  return { ...parseWebhookUrl(await readSecret(c.id)), credentialId: c.id };
}

export async function webhookView(): Promise<WebhookView> {
  const c = await activeCredential("bitrix");
  if (!c) return NO_WEBHOOK;
  const m = c.meta as { host?: string; userId?: string; scopes?: string[] };
  const scopes = Array.isArray(m.scopes) ? m.scopes.filter((x): x is string => typeof x === "string") : [];
  return {
    connected: true,
    masked: m.host ? `${m.host}/rest/${m.userId ?? "?"}/${c.secretHint ?? "••••"}` : null,
    host: m.host ?? null, scopes, missing: scopes.length ? NEEDED_SCOPES.filter((s) => !scopes.includes(s)) : [],
    checkedAt: c.healthCheckedAt ? c.healthCheckedAt.toISOString() : null, health: c.health,
  };
}

async function probe(p: ParsedWebhook, net: Net): Promise<string[]> {
  const rest = new BitrixRest({ base: p.base, ...net });
  try {
    await rest.call("profile");
    const sc = await rest.call<string[]>("scope");
    return Array.isArray(sc.result) ? sc.result.map(String) : [];
  } catch (e) {
    if (e instanceof BitrixAuthError) throw new ConnectError(t("migration.err.hookRejected"), 400);
    if (e instanceof BitrixError) throw new ConnectError(e.code === "network" ? t("migration.err.hookNetwork") : t("migration.err.hookFailed"), 502);
    throw e;
  }
}

/** Проверить и сохранить вебхук (прошлый отзывается). Адрес не логируется и не возвращается. */
export async function connectWebhook(url: string, actor: Actor, net: Net = {}): Promise<WebhookView> {
  let p: ParsedWebhook;
  try { p = parseWebhookUrl(url); } catch (e) { throw new ConnectError(e instanceof WebhookUrlError ? t("migration.err.hookFormat") : t("migration.err.hookFailed"), 400); }
  const scopes = await probe(p, net);
  const old = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "bitrix"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  // подсказка для экрана — последние 4 знака ключа; сам ключ в `meta` не кладём
  const cred = await saveCredential({
    provider: "bitrix", business: null, authMode: "webhook_url", label: p.host, status: "active", secret: p.base,
    scopes, meta: { host: p.host, userId: p.userId, scopes }, actor,
  });
  await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: new Date(), secretHint: `••••${p.key.slice(-4)}` }).where(eq(schema.integrationCredentials.id, cred.id));
  for (const o of old) if (o.id !== cred.id) await revokeCredential(o.id, actor);
  return webhookView();
}

/** «Проверить»: те же два чтения; отмечает подключение рабочим или сломанным. */
export async function checkWebhook(net: Net = {}): Promise<{ ok: boolean; message: string; view: WebhookView }> {
  const hook = await readWebhook().catch(() => null);
  if (!hook) return { ok: false, message: t("migration.err.notConnected"), view: NO_WEBHOOK };
  try {
    const scopes = await probe(hook, net);
    await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: new Date(), scopes, meta: { host: hook.host, userId: hook.userId, scopes }, updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, hook.credentialId));
    return { ok: true, message: t("migration.hook.checkOk"), view: await webhookView() };
  } catch (e) {
    await db().update(schema.integrationCredentials).set({ health: "broken", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, hook.credentialId));
    return { ok: false, message: e instanceof ConnectError ? e.message : t("migration.err.hookFailed"), view: await webhookView() };
  }
}

export async function disconnectWebhook(actor: Actor): Promise<number> {
  const rows = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "bitrix"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  for (const r of rows) await revokeCredential(r.id, actor);
  return rows.length;
}

export { maskWebhook };
