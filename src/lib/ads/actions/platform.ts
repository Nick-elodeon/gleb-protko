/**
 * Which mutator writes to which platform, and with which credentials (M3-2). Meta: `metaMutator` (providers/meta.ts). Google: the
 * mutator of `./google-mutator.ts` behind `ads.actions.google`; its access token comes from the Google lane (`setGoogleTokenSource`).
 * Tests replace a mutator with `setMutatorForTests`; real HTTP is reached only through `setMetaFetch` / `setGoogleMutateFetch`.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount } from "@/lib/db/schema";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { UserError } from "@/lib/crm/errors";
import { readSecret } from "@/lib/integrations/credentials";
import { BucThrottle } from "../buc";
import { metaMutator, cabinetOf } from "../providers/meta";
import type { AdMutator, ProviderCtx } from "../providers/types";
import { googleMutator, googleAccessToken } from "./google-mutator";

const g = globalThis as unknown as { __gpMutators?: Partial<Record<string, AdMutator>> };

/** Tests only: a fake mutator for a platform (null restores the real one). */
export function setMutatorForTests(platform: string, m: AdMutator | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("setMutatorForTests: только в тестах");
  g.__gpMutators = { ...(g.__gpMutators ?? {}), [platform]: m ?? undefined };
}

export class ActionsDisabled extends UserError {
  constructor(message: string) { super(message, 409); }
}

/** Flags: `ads.actions` for everything, `ads.actions.google` on top for Google. */
export async function assertActionsEnabled(platform: string): Promise<void> {
  const f = await loadFeatureFlags();
  if (f["ads.actions"] !== true) throw new ActionsDisabled("Действия в рекламных кабинетах выключены (флаг «ads.actions»). Включает владелец.");
  if (platform === "google" && f["ads.actions.google"] !== true) throw new ActionsDisabled("Действия в Google Ads выключены (флаг «ads.actions.google»).");
  if (platform !== "meta" && platform !== "google") throw new ActionsDisabled(`Платформа «${platform}» не поддерживает действия.`);
}

export function mutatorFor(platform: string): AdMutator {
  const fake = g.__gpMutators?.[platform];
  if (fake) return fake;
  if (platform === "meta") return metaMutator;
  if (platform === "google") return googleMutator;
  throw new ActionsDisabled(`Платформа «${platform}» не поддерживает действия.`);
}

export async function accountByExternal(platform: string, externalId: string): Promise<AdAccount | null> {
  const rows = await db().select().from(schema.adAccounts).where(eq(schema.adAccounts.externalId, externalId));
  return rows.find((r) => r.platform === platform) ?? null;
}

/** Credentials for one write (decrypted in memory for this call only). */
export async function ctxFor(account: AdAccount): Promise<ProviderCtx> {
  if (g.__gpMutators?.[account.platform]) return { token: "test", account: cabinetOf(account), throttle: new BucThrottle({ sleep: async () => undefined, maxRetries: 0 }) };
  if (!account.credentialId) throw new UserError("Кабинет не подключён: нет доступа для изменений.", 409);
  const token = account.platform === "google" ? await googleAccessToken(account) : await readSecret(account.credentialId);
  // maxRetries 0: reads before a write are not repeated either (a stale read is worse than an honest «повторите позже»)
  return { token, account: cabinetOf(account), throttle: new BucThrottle({ maxRetries: 0 }) };
}
