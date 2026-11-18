/** Google Ads cabinets and their binding to a business (M2-1). Same rules as Meta: a found cabinet starts DISABLED until the owner chooses. */
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, Business } from "@/lib/db/schema";
import { toView, revokeCredential, type CredentialView } from "@/lib/integrations/credentials";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { applyBinding, BindingError, previewBinding, type BindingPreview, type BindingResult } from "@/lib/ads/binding";
import { rateFor } from "@/lib/ads/fx";
import { googleOpsState, type OpsState } from "@/lib/ads/sync/google";
import type { Choice } from "../meta/accounts";
import { CHOICES } from "../meta/accounts";

export type GoogleAccountView = Omit<AdAccount, "credentialId"> & { choice: Choice; needsRate: boolean; campaigns: number; moneyStored: boolean };
const choiceOf = (a: Pick<AdAccount, "syncEnabled" | "defaultBusiness">): Choice => (!a.syncEnabled ? "off" : a.defaultBusiness ?? "prefix");

export async function listGoogleAccounts(): Promise<GoogleAccountView[]> {
  const rows = await db().select().from(schema.adAccounts).where(eq(schema.adAccounts.platform, "google")).orderBy(schema.adAccounts.name);
  const counts = await db().select({ account: schema.adsObjects.accountId, n: sql<number>`count(*) filter (where ${schema.adsObjects.level} = 'campaign' and ${schema.adsObjects.removedAt} is null)::int` })
    .from(schema.adsObjects).where(eq(schema.adsObjects.platform, "google")).groupBy(schema.adsObjects.accountId);
  const m = new Map(counts.map((c) => [c.account, c.n]));
  const today = new Date().toISOString().slice(0, 10);
  const out: GoogleAccountView[] = [];
  for (const a of rows) {
    const { credentialId: _c, ...rest } = a;
    void _c;
    out.push({ ...rest, choice: choiceOf(a), needsRate: a.currency !== "EUR" && (await rateFor(a.currency, today)) === null, campaigns: m.get(a.externalId) ?? 0, moneyStored: (m.get(a.externalId) ?? 0) > 0 });
  }
  return out;
}

export async function googleConnectionOverview(): Promise<{ credential: CredentialView | null; accounts: GoogleAccountView[]; ops: OpsState }> {
  const [c] = await db().select().from(schema.integrationCredentials)
    .where(and(eq(schema.integrationCredentials.provider, "google_ads"), ne(schema.integrationCredentials.status, "revoked"))).orderBy(desc(schema.integrationCredentials.createdAt)).limit(1);
  return { credential: c ? toView(c) : null, accounts: await listGoogleAccounts(), ops: await googleOpsState() };
}

export async function previewGoogleBinding(accountExternalId: string, choice: Choice, opts: { from?: string } = {}): Promise<BindingPreview | null> {
  const [a] = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.externalId, accountExternalId), eq(schema.adAccounts.platform, "google")));
  if (!a) throw new BindingError("Аккаунт Google не найден.", 404);
  const next: Business | null = choice === "polar" || choice === "homestory" ? choice : null;
  if (next === a.defaultBusiness) return null;
  return previewBinding({ type: "account_default", accountId: accountExternalId, business: next }, opts);
}

export async function bindGoogleAccount(accountExternalId: string, choice: Choice, o: { actor: Actor; from?: string; expectSpendCents?: number }): Promise<{ account: GoogleAccountView; rebind: BindingResult | null; firstEnable: boolean }> {
  if (!(CHOICES as readonly string[]).includes(choice)) throw new BindingError("Неизвестный выбор привязки.");
  const [a] = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.externalId, accountExternalId), eq(schema.adAccounts.platform, "google")));
  if (!a) throw new BindingError("Аккаунт Google не найден.", 404);
  const next: Business | null = choice === "polar" || choice === "homestory" ? choice : null;
  let rebind: BindingResult | null = null;
  if (choice !== "off" && next !== a.defaultBusiness) rebind = await applyBinding({ type: "account_default", accountId: accountExternalId, business: next }, { actor: o.actor, from: o.from, expectSpendCents: o.expectSpendCents });
  const enable = choice !== "off";
  await withTx(async (tx) => {
    await tx.update(schema.adAccounts).set({ syncEnabled: enable }).where(eq(schema.adAccounts.id, a.id));
    if (enable !== a.syncEnabled) await mutate(tx, { entityType: "ad_account", entityId: accountExternalId, action: "status", actor: o.actor, changes: { sync_enabled: [a.syncEnabled, enable], choice: [choiceOf(a), choice], platform: [null, "google"] } });
  });
  const view = (await listGoogleAccounts()).find((x) => x.externalId === accountExternalId)!;
  return { account: view, rebind, firstEnable: enable && !a.syncEnabled };
}

/** Disconnect: the ciphertext is deleted at once, sync stops, history stays. */
export async function disconnectGoogle(actor: Actor): Promise<number> {
  const live = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "google_ads"), ne(schema.integrationCredentials.status, "revoked")));
  for (const c of live) await revokeCredential(c.id, actor);
  await db().update(schema.adAccounts).set({ syncEnabled: false, credentialId: null }).where(eq(schema.adAccounts.platform, "google"));
  return live.length;
}

/** After the first bind: structure first, then a 30 day backfill and the search terms (workers skip what the budget does not allow). */
export async function queueGoogleInitialSync(accountExternalId: string): Promise<void> {
  const { enqueue, Q } = await import("@/lib/queue");
  for (const job of ["structure", "backfill", "search_terms", "recommendations"] as const) await enqueue(Q.adsSyncGoogle, { job, accountId: accountExternalId, manual: true }, { singletonKey: `ads-sync-google:${job}:${accountExternalId}:init` });
}
