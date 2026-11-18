/**
 * Answers that «Деньги маркетинга» needs from the owner and the accountant (P1-14): the non-recoverable VAT share (Q-F1), which legal
 * entity each business is (Q-F2/Q-F3), who pays Meta (`ad_accounts.payer_entity`) and whether its figure already includes VAT.
 * Owner only. Also the mark «Это счёт платформы» on an expense, which keeps the invoice out of the marketing spend (no double count).
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { NotFound, UserError } from "../crm/errors";
import { mutate, userActor, withTx } from "../mutate";

const Biz = z.enum(["polar", "homestory"]);
export const MoneySettingsInput = z.object({
  business: Biz,
  /** 0..100, null = «ещё не знаю»: the default 21 % is used and marked as an assumption. */
  vatNonrecoverablePct: z.number().min(0).max(100).nullable().optional(),
  sameLegalEntity: z.boolean().nullable().optional(),
  legalEntity: z.string().trim().max(120).nullable().optional(),
  /** `payerEntity` is written to `ad_accounts.payer_entity` of the Meta cabinets of the business; «НДС уже в цифре» is kept per platform. */
  payer: z.object({ platform: z.enum(["meta", "google"]), payerEntity: z.string().trim().max(120).optional(), vatIncludedInSpend: z.boolean().nullable() }).optional(),
});

export async function saveMoneySettings(s: Session, raw: unknown): Promise<void> {
  const p = MoneySettingsInput.safeParse(raw);
  if (!p.success) throw new UserError("Проверьте значения: доля НДС от 0 до 100.", 422);
  const v = p.data;
  if (s.role !== "owner") assertCan(s, "marketing.view_all", undefined, "Налоги и юрлица задаёт только владелец.");
  assertCan(s, "ads.read", { business: v.business });
  await withTx(async (tx) => {
    const T = schema.marketingMoneySettings;
    const [cur] = await tx.select().from(T).where(eq(T.business, v.business));
    const patch: Partial<typeof T.$inferInsert> = { updatedAt: new Date() };
    if (v.vatNonrecoverablePct !== undefined) Object.assign(patch, { vatNonrecoverablePct: v.vatNonrecoverablePct, vatAnsweredBy: v.vatNonrecoverablePct == null ? null : s.userId, vatAnsweredAt: v.vatNonrecoverablePct == null ? null : new Date() });
    if (v.sameLegalEntity !== undefined) patch.sameLegalEntity = v.sameLegalEntity;
    if (v.legalEntity !== undefined) patch.legalEntity = v.legalEntity || null;
    await tx.insert(T).values({ business: v.business, ...patch }).onConflictDoUpdate({ target: T.business, set: patch });
    await mutate(tx, { entityType: "marketing_money_settings", entityId: v.business, actor: userActor(s.userId), changes: {
      ...(v.vatNonrecoverablePct !== undefined ? { vatNonrecoverablePct: [cur?.vatNonrecoverablePct ?? null, v.vatNonrecoverablePct] as [unknown, unknown] } : {}),
      ...(v.sameLegalEntity !== undefined ? { sameLegalEntity: [cur?.sameLegalEntity ?? null, v.sameLegalEntity] as [unknown, unknown] } : {}),
    } });
    if (v.payer) {
      const vatIncluded = { ...(cur?.vatIncluded ?? {}), [v.payer.platform]: v.payer.vatIncludedInSpend };
      await tx.update(T).set({ vatIncluded, updatedAt: new Date() }).where(eq(T.business, v.business));
      await mutate(tx, { entityType: "marketing_money_settings", entityId: v.business, actor: userActor(s.userId), changes: { [`vatIncluded.${v.payer.platform}`]: [cur?.vatIncluded?.[v.payer.platform] ?? null, v.payer.vatIncludedInSpend] } });
      if (v.payer.platform === "meta" && v.payer.payerEntity !== undefined) {
        const A = schema.adAccounts;
        const accounts = await tx.select().from(A).where(and(eq(A.platform, "meta"), eq(A.defaultBusiness, v.business)));
        const payer = v.payer.payerEntity || null;
        if (payer && !accounts.length) throw new UserError("Сначала подключите и привяжите кабинет Meta к бизнесу: плательщик хранится в карточке кабинета.", 422);
        for (const a of accounts) {
          if ((a.payerEntity ?? null) === payer) continue;
          await tx.update(A).set({ payerEntity: payer }).where(eq(A.id, a.id));
          await mutate(tx, { entityType: "ad_account", entityId: a.externalId, action: "update", actor: userActor(s.userId), changes: { payer_entity: [a.payerEntity, payer] } });
        }
      }
    }
  });
}

/** «Это счёт платформы»: an invoice of Meta/Google itself is already inside the ad spend; the flag removes it from «другие расходы на маркетинг». */
export async function setPlatformInvoice(s: Session, expenseId: string, value: boolean): Promise<void> {
  const E = schema.expenses;
  const [e] = await db().select().from(E).where(eq(E.id, expenseId));
  if (!e) throw new NotFound("Расход не найден.");
  assertCan(s, "finance.write", e.business ? { business: e.business } : undefined, "Менять расход может тот, у кого есть право на финансы.");
  if (e.platformInvoice === value) return;
  await withTx(async (tx) => {
    await tx.update(E).set({ platformInvoice: value }).where(eq(E.id, expenseId));
    await mutate(tx, { entityType: "expense", entityId: expenseId, actor: userActor(s.userId), changes: { platformInvoice: [e.platformInvoice, value] } });
  });
}
