/**
 * Тестовая среда и «первая настоящая правка» (M3-13, critic P1-23). Each cabinet has a mutations mode:
 *   - `off` (default): nothing is written, whatever the flags say;
 *   - `test`: only a test cabinet (Meta sandbox / Google test account under a test MCC, `is_test`) or a campaign flagged «тест»
 *     on a live cabinet (1 €/день) may be changed;
 *   - `live`: every campaign of the cabinet. Allowed only after at least one successful test mutation on the same platform
 *     (the first check of a mutation on live money is forbidden) and only by the owner with a fresh step-up AND 2FA on.
 * Every switch is audited. The route performs `requireStepUp(s, {require2fa: true})` and passes `stepUpUntil`.
 */
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, AdPlatform, AdsObject } from "@/lib/db/schema";
import type { CanSession } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { assertCapsToEnable, businessesOfAccount } from "./caps";

export type MutationsMode = "off" | "test" | "live";
/** A campaign marked «тест» on a live cabinet spends at most this much a day (runbook: 1 €/день; a little headroom). */
export const TEST_CAMPAIGN_MAX_DAILY_CENTS = 500;

const ownerWithStepUp = (s: CanSession) => s.role === "owner" && (s.stepUpUntil ?? 0) > Date.now();

/** Is the campaign of this object flagged «тест» (on a live cabinet)? */
export async function isTestCampaign(o: Pick<AdsObject, "platform" | "campaignExternalId" | "level" | "flags">): Promise<boolean> {
  if (o.level === "campaign") return o.flags?.test === true;
  if (!o.campaignExternalId) return false;
  const [c] = await db().select({ flags: schema.adsObjects.flags }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, o.platform), eq(schema.adsObjects.externalId, o.campaignExternalId), eq(schema.adsObjects.level, "campaign")));
  return c?.flags?.test === true;
}

/** Why this cabinet / object may not be written now (null = may). Also tells whether the write counts as a test. */
export async function mutationGate(account: Pick<AdAccount, "mutationsMode" | "isTest" | "name">, object: Pick<AdsObject, "platform" | "campaignExternalId" | "level" | "flags"> | null): Promise<{ blocked: string | null; isTest: boolean }> {
  const testObject = account.isTest || (object ? await isTestCampaign(object) : false);
  if (account.mutationsMode === "off") return { blocked: `Изменения в кабинете «${account.name}» не включены: владелец включает их в «Подключениях» (сначала тестовый режим).`, isTest: testObject };
  if (account.mutationsMode === "test" && !testObject) return { blocked: "Кабинет в тестовом режиме: менять можно только тестовый кабинет или кампанию с пометкой «тест». Первая правка на боевых кампаниях запрещена до успешной проверки.", isTest: false };
  return { blocked: null, isTest: testObject };
}

/** A successful mutation on a test cabinet / test campaign of this platform exists. */
export async function testPassed(platform: AdPlatform): Promise<boolean> {
  const rows = await db().select({ id: schema.adsActions.id }).from(schema.adsActions)
    // a REAL write: an action closed without a request («уже в нужном состоянии», attempts = 0) proves nothing about mutations
    .where(and(eq(schema.adsActions.platform, platform), eq(schema.adsActions.isTest, true), eq(schema.adsActions.status, "ok"), gt(schema.adsActions.attempts, 0))).limit(1);
  return rows.length > 0;
}

export async function setMutationsMode(s: CanSession, accountId: string, mode: MutationsMode): Promise<AdAccount> {
  if (!ownerWithStepUp(s)) throw new UserError("Режим изменений кабинета меняет только владелец, подтвердив кодом 2FA.", 403);
  const [a] = await db().select().from(schema.adAccounts).where(eq(schema.adAccounts.id, accountId));
  if (!a) throw new NotFound("Кабинет не найден.");
  // S5: без потолка в день и бюджета на месяц изменения в кабинете не включаются (ни «тест», ни «боевой»); выключить можно всегда
  if (mode !== "off") await assertCapsToEnable(await businessesOfAccount(accountId));
  if (mode === "live" && !a.isTest && !(await testPassed(a.platform))) {
    throw new UserError("Сначала проверьте изменение на тестовом кабинете или тест-кампании (пауза и возврат): без этого боевой режим не включается.", 409);
  }
  return withTx(async (tx) => {
    const [row] = await tx.update(schema.adAccounts).set({ mutationsMode: mode, mutationsArmedBy: mode === "off" ? null : s.userId, mutationsArmedAt: mode === "off" ? null : new Date() })
      .where(eq(schema.adAccounts.id, accountId)).returning();
    await mutate(tx, { entityType: "ad_account", entityId: accountId, actor: userActor(s.userId), changes: { mutationsMode: [a.mutationsMode, mode] } });
    return row;
  });
}

/** Mark a cabinet as a test cabinet, or a campaign as «тест» (owner + step-up). */
export async function setTestMark(s: CanSession, target: { accountId: string; isTest: boolean } | { campaignObjectId: string; test: boolean }): Promise<void> {
  if (!ownerWithStepUp(s)) throw new UserError("Пометку «тест» ставит только владелец, подтвердив кодом.", 403);
  await withTx(async (tx) => {
    if ("accountId" in target) {
      const [a] = await tx.select().from(schema.adAccounts).where(eq(schema.adAccounts.id, target.accountId));
      if (!a) throw new NotFound("Кабинет не найден.");
      await tx.update(schema.adAccounts).set({ isTest: target.isTest }).where(eq(schema.adAccounts.id, a.id));
      await mutate(tx, { entityType: "ad_account", entityId: a.id, actor: userActor(s.userId), changes: { isTest: [a.isTest, target.isTest] } });
    } else {
      const [o] = await tx.select().from(schema.adsObjects).where(eq(schema.adsObjects.id, target.campaignObjectId));
      if (!o || o.level !== "campaign") throw new UserError("Пометку «тест» ставят на кампанию.", 422);
      if (target.test) {
        // M3-13: «тест» is a 1 €/day campaign on a live cabinet, not a way to open a real campaign in test mode
        const kids = await tx.select({ c: schema.adsObjects.budgetDailyCents, l: schema.adsObjects.budgetLifetimeCents }).from(schema.adsObjects)
          .where(and(eq(schema.adsObjects.platform, o.platform), eq(schema.adsObjects.campaignExternalId, o.externalId), inArray(schema.adsObjects.level, ["adset", "ad_group"]), isNull(schema.adsObjects.removedAt)));
        const daily = (o.budgetDailyCents ?? 0) + kids.reduce((x, k) => x + (k.c ?? 0), 0);
        if (o.budgetLifetimeCents != null || kids.some((k) => k.l != null) || daily > TEST_CAMPAIGN_MAX_DAILY_CENTS) throw new UserError(`Пометка «тест» — только для кампании с дневным бюджетом до ${TEST_CAMPAIGN_MAX_DAILY_CENTS / 100} € (сейчас ${(daily / 100).toFixed(2).replace(".", ",")} €).`, 422);
      }
      await tx.update(schema.adsObjects).set({ flags: { ...o.flags, test: target.test } }).where(eq(schema.adsObjects.id, o.id));
      await mutate(tx, { entityType: "ads_object", entityId: o.id, actor: userActor(s.userId), changes: { test: [o.flags?.test ?? false, target.test] } });
    }
  });
}
