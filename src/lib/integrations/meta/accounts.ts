/**
 * Cabinets of the Meta connection and their binding to a business (M1-1, MARKETING-PLAN B.3 / 4.1 step 6).
 * A found cabinet starts DISABLED (nothing is synced, no money is read). The owner chooses for each one:
 *   polar | homestory   the whole cabinet belongs to one business (a campaign of the other one is still split off by its prefix);
 *   prefix              mixed cabinet: every campaign goes by its name prefix, the rest is «Не распределено»;
 *   off                 do not use.
 * Changing the business of a cabinet that already has money in it goes through `applyBinding` (preview, from a date, closed months stay).
 */
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, Business } from "@/lib/db/schema";
import { toView, revokeCredential, type CredentialView } from "@/lib/integrations/credentials";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { applyBinding, BindingError, previewBinding, type BindingPreview, type BindingResult } from "@/lib/ads/binding";
import { rateFor } from "@/lib/ads/fx";

export type Choice = Business | "prefix" | "off";
export const CHOICES = ["polar", "homestory", "prefix", "off"] as const;

export type AccountView = Omit<AdAccount, "credentialId"> & { choice: Choice; needsRate: boolean; campaigns: number; moneyStored: boolean };

const choiceOf = (a: Pick<AdAccount, "syncEnabled" | "defaultBusiness">): Choice => (!a.syncEnabled ? "off" : a.defaultBusiness ?? "prefix");

export async function listAccounts(): Promise<AccountView[]> {
  const rows = await db().select().from(schema.adAccounts).where(eq(schema.adAccounts.platform, "meta")).orderBy(schema.adAccounts.name);
  const counts = await db().select({ account: schema.adsObjects.accountId, n: sql<number>`count(*) filter (where ${schema.adsObjects.level} = 'campaign' and ${schema.adsObjects.removedAt} is null)::int` })
    .from(schema.adsObjects).where(eq(schema.adsObjects.platform, "meta")).groupBy(schema.adsObjects.accountId);
  const m = new Map(counts.map((c) => [c.account, c.n]));
  const today = new Date().toISOString().slice(0, 10);
  const out: AccountView[] = [];
  for (const a of rows) {
    const { credentialId: _c, ...rest } = a;
    void _c;
    out.push({ ...rest, choice: choiceOf(a), needsRate: a.currency !== "EUR" && (await rateFor(a.currency, today)) === null, campaigns: m.get(a.externalId) ?? 0, moneyStored: (m.get(a.externalId) ?? 0) > 0 });
  }
  return out;
}

/** What the connection screen shows: the latest credential (any live status), cabinets, last usage. Never a secret. */
export async function connectionOverview(): Promise<{ credential: CredentialView | null; accounts: AccountView[]; usage: { accountId: string; ops: number; errors: number; throttlePctMax: number }[] }> {
  const [c] = await db().select().from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "meta_ads"), ne(schema.integrationCredentials.status, "revoked"))).orderBy(desc(schema.integrationCredentials.createdAt)).limit(1);
  const day = new Date().toISOString().slice(0, 10);
  const usage = await db().select({ accountId: schema.adsApiUsage.accountId, ops: schema.adsApiUsage.ops, errors: schema.adsApiUsage.errors, throttlePctMax: schema.adsApiUsage.throttlePctMax }).from(schema.adsApiUsage)
    .where(and(eq(schema.adsApiUsage.platform, "meta"), eq(schema.adsApiUsage.date, day)));
  return { credential: c ? toView(c) : null, accounts: await listAccounts(), usage };
}

/** Preview of a business change for a cabinet (what would move, from which date). Nothing is written. */
export async function previewAccountBinding(accountExternalId: string, choice: Choice, opts: { from?: string } = {}): Promise<BindingPreview | null> {
  const [a] = await db().select().from(schema.adAccounts).where(eq(schema.adAccounts.externalId, accountExternalId));
  if (!a) throw new BindingError("Кабинет не найден.", 404);
  const next: Business | null = choice === "polar" || choice === "homestory" ? choice : null;
  if (next === a.defaultBusiness) return null;
  return previewBinding({ type: "account_default", accountId: accountExternalId, business: next }, opts);
}

export type BindAccountResult = { account: AccountView; rebind: BindingResult | null; firstEnable: boolean };

export async function bindAccount(accountExternalId: string, choice: Choice, o: { actor: Actor; from?: string; expectSpendCents?: number }): Promise<BindAccountResult> {
  if (!(CHOICES as readonly string[]).includes(choice)) throw new BindingError("Неизвестный выбор привязки.");
  const [a] = await db().select().from(schema.adAccounts).where(eq(schema.adAccounts.externalId, accountExternalId));
  if (!a) throw new BindingError("Кабинет не найден.", 404);
  const next: Business | null = choice === "polar" || choice === "homestory" ? choice : null;
  let rebind: BindingResult | null = null;
  if (choice !== "off" && next !== a.defaultBusiness) rebind = await applyBinding({ type: "account_default", accountId: accountExternalId, business: next }, { actor: o.actor, from: o.from, expectSpendCents: o.expectSpendCents });
  const enable = choice !== "off";
  await withTx(async (tx) => {
    await tx.update(schema.adAccounts).set({ syncEnabled: enable }).where(eq(schema.adAccounts.externalId, accountExternalId));
    if (enable !== a.syncEnabled) await mutate(tx, { entityType: "ad_account", entityId: accountExternalId, action: "status", actor: o.actor, changes: { sync_enabled: [a.syncEnabled, enable], choice: [choiceOf(a), choice] } });
  });
  const view = (await listAccounts()).find((x) => x.externalId === accountExternalId)!;
  return { account: view, rebind, firstEnable: enable && !a.syncEnabled };
}

export async function setPayerEntity(accountExternalId: string, payer: string | null, actor: Actor): Promise<void> {
  const v = payer?.trim().slice(0, 120) || null;
  await withTx(async (tx) => {
    const [a] = await tx.select().from(schema.adAccounts).where(eq(schema.adAccounts.externalId, accountExternalId)).for("update");
    if (!a) throw new BindingError("Кабинет не найден.", 404);
    await tx.update(schema.adAccounts).set({ payerEntity: v }).where(eq(schema.adAccounts.externalId, accountExternalId));
    await mutate(tx, { entityType: "ad_account", entityId: accountExternalId, action: "update", actor, changes: { payer_entity: [a.payerEntity, v] } });
  });
}

/** Disconnect: the ciphertext is deleted at once, sync stops, history stays. */
export async function disconnectMeta(actor: Actor): Promise<number> {
  const live = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "meta_ads"), ne(schema.integrationCredentials.status, "revoked")));
  for (const c of live) await revokeCredential(c.id, actor);
  await db().update(schema.adAccounts).set({ syncEnabled: false, credentialId: null }).where(eq(schema.adAccounts.platform, "meta"));
  return live.length;
}
