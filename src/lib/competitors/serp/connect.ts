/**
 * SERP provider connection (M5-1, plan 4.4). The OWNER enters the API login and password in the panel (Подключения → Конкуренты, step-up first);
 * they are checked against the provider, saved only through `integrations/credentials` (AES-GCM, hint «…a3f9») and never returned. The provider
 * terms and the date they were read go to `serp_provider_registry`. The monthly limit (default $10 for both businesses) sits in the credential's
 * non-secret `meta`; `budget.ts` stops the scanner at the limit.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { activeCredential, readSecret, revokeCredential, saveCredential, toView, type CredentialView } from "@/lib/integrations/credentials";
import { ConnectError } from "@/lib/integrations/meta/connect";
import { IntegrationHttpError } from "@/lib/integrations/http";
import { safeMessage } from "@/lib/integrations/redact";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { providerByKey } from "./index";
import type { SerpAuth, SerpProvider } from "./types";

export const DEFAULT_MONTHLY_LIMIT_USD = 10;

export type SerpSecret = SerpAuth & { provider: string };
const parseSecret = (text: string): SerpSecret => { const j = JSON.parse(text) as SerpSecret; return { provider: j.provider, login: j.login, password: j.password }; };

export type ConnectSerpInput = { provider: string; login: string; password: string; monthlyLimitUsd?: number; tosCheckedAt?: string; tosNote?: string; actor: Actor; impl?: SerpProvider };

export async function connectSerp(i: ConnectSerpInput): Promise<{ credential: CredentialView; balanceUsd?: number }> {
  const provider = i.impl ?? providerByKey(i.provider);
  if (!provider) throw new ConnectError("Такого поставщика выдачи нет в списке.");
  const login = i.login.trim(), password = i.password.trim();
  if (login.length < 3 || password.length < 6) throw new ConnectError("Введите логин и пароль API поставщика.");
  const limit = i.monthlyLimitUsd ?? DEFAULT_MONTHLY_LIMIT_USD;
  if (!(limit > 0 && limit <= 1000)) throw new ConnectError("Месячный лимит: от 1 до 1000 долларов.");
  let check;
  try { check = await provider.checkAuth({ login, password }); }
  catch (e) { throw new ConnectError(`Не удалось проверить доступ: ${safeMessage(e, [password])}`, e instanceof IntegrationHttpError && e.transient ? 502 : 400); }
  if (!check.ok) throw new ConnectError(check.message ?? "Поставщик не принял логин и пароль.");
  const old = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "serp"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  const credential = await saveCredential({
    provider: "serp", authMode: "api_login", label: provider.label, secret: JSON.stringify({ provider: provider.key, login, password } satisfies SerpSecret), status: "active",
    meta: { serpProvider: provider.key, monthlyLimitUsd: limit, tosUrl: provider.tosUrl }, actor: i.actor,
  });
  await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: new Date() }).where(eq(schema.integrationCredentials.id, credential.id));
  for (const o of old) if (o.id !== credential.id) await revokeCredential(o.id, i.actor);
  if (i.tosCheckedAt) await registerTos({ provider: provider.key, tosUrl: provider.tosUrl, checkedAt: i.tosCheckedAt, note: i.tosNote ?? "", actor: i.actor });
  return { credential: { ...credential, health: "ok" }, balanceUsd: check.balanceUsd };
}

export async function disconnectSerp(actor: Actor): Promise<number> {
  const rows = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "serp"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  for (const r of rows) await revokeCredential(r.id, actor);
  return rows.length;
}

/** Active credential with the provider adapter and the decrypted login: for one run only. */
export async function loadSerp(): Promise<{ id: string; provider: SerpProvider; auth: SerpAuth; limitMicros: number } | null> {
  const c = await activeCredential("serp");
  if (!c) return null;
  const s = parseSecret(await readSecret(c.id));
  const provider = providerByKey(s.provider);
  if (!provider) return null;
  const limit = Number((c.meta as { monthlyLimitUsd?: number }).monthlyLimitUsd ?? DEFAULT_MONTHLY_LIMIT_USD);
  return { id: c.id, provider, auth: { login: s.login, password: s.password }, limitMicros: Math.round(limit * 1_000_000) };
}

export async function markSerpBroken(credentialId: string, message: string): Promise<void> {
  await db().update(schema.integrationCredentials).set({ status: "broken", health: "broken", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, credentialId));
  void message;
}

export async function setMonthlyLimit(usd: number, actor: Actor): Promise<number> {
  if (!(usd > 0 && usd <= 1000)) throw new ConnectError("Месячный лимит: от 1 до 1000 долларов.");
  const c = await activeCredential("serp");
  if (!c) throw new ConnectError("Поставщик выдачи не подключён.", 404);
  const before = Number((c.meta as { monthlyLimitUsd?: number }).monthlyLimitUsd ?? DEFAULT_MONTHLY_LIMIT_USD);
  await withTx(async (tx) => {
    await tx.update(schema.integrationCredentials).set({ meta: { ...c.meta, monthlyLimitUsd: usd }, updatedAt: new Date() }).where(eq(schema.integrationCredentials.id, c.id));
    await mutate(tx, { entityType: "integration_credential", entityId: c.id, action: "update", actor, changes: { monthlyLimitUsd: [before, usd] } });
  });
  return usd;
}

/** A line of the provider register: the terms were read on `checkedAt` (a date). */
export async function registerTos(i: { provider: string; tosUrl: string; checkedAt: string; note?: string; actor: Actor }): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.checkedAt)) throw new ConnectError("Дата проверки условий: ГГГГ-ММ-ДД.");
  await withTx(async (tx) => {
    const [row] = await tx.insert(schema.serpProviderRegistry).values({ provider: i.provider, tosUrl: i.tosUrl, checkedAt: i.checkedAt, checkedBy: i.actor.kind === "user" ? i.actor.id ?? null : null, note: (i.note ?? "").slice(0, 1000) }).returning();
    await mutate(tx, { entityType: "serp_provider_registry", entityId: row.id, action: "create", actor: i.actor, changes: { provider: [null, i.provider], checkedAt: [null, i.checkedAt] } });
  });
}
export async function latestTos(provider: string) {
  const [r] = await db().select().from(schema.serpProviderRegistry).where(eq(schema.serpProviderRegistry.provider, provider)).orderBy(desc(schema.serpProviderRegistry.checkedAt), desc(schema.serpProviderRegistry.createdAt)).limit(1);
  return r ?? null;
}

export type SerpOverview = { credential: CredentialView | null; provider: { key: string; label: string; tosUrl: string } | null; limitUsd: number; spentUsd: number; monthLabel: string; tos: { checkedAt: string; note: string } | null };
export async function serpOverview(now = new Date()): Promise<SerpOverview> {
  const c = await activeCredential("serp");
  const { monthSpendMicros, monthKey } = await import("./budget");
  const key = (c?.meta as { serpProvider?: string } | undefined)?.serpProvider ?? null;
  const p = key ? providerByKey(key) : null;
  const tos = key ? await latestTos(key) : null;
  return {
    credential: c ? toView(c) : null, provider: p ? { key: p.key, label: p.label, tosUrl: p.tosUrl } : null,
    limitUsd: Number((c?.meta as { monthlyLimitUsd?: number } | undefined)?.monthlyLimitUsd ?? DEFAULT_MONTHLY_LIMIT_USD), spentUsd: (await monthSpendMicros(now)) / 1_000_000, monthLabel: monthKey(now),
    tos: tos ? { checkedAt: tos.checkedAt, note: tos.note } : null,
  };
}
