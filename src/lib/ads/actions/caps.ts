/**
 * Потолки до действий в кабинетах (03-spec §8, S5). Прежде чем панель получит право менять рекламу (`ads.actions` и режим «тест» / «боевой»
 * у кабинета), у каждого затронутого бизнеса должны быть заданы ВЛАДЕЛЬЦЕМ:
 *   • потолок суммы дневных бюджетов («Потолок в день»): без него нельзя поднять расход, и включение блокируется;
 *   • бюджет на месяц (не допущение по умолчанию).
 * Это проверка включения. Пауза и «Стоп всё» работают всегда: безопасное направление ничем не блокируется.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { setFeatureFlag } from "@/lib/auth/flags";
import { UserError } from "@/lib/crm/errors";
import { resolveTargets } from "@/lib/marketing/targets";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { fmtMoney } from "@/lib/money";

export type CapsStatus = {
  business: Business; ok: boolean; dailyCents: number | null; monthlyCents: number | null;
  missing: ("daily" | "monthly")[];
  /** Понятный текст для владельца (null, если всё задано). */
  text: string | null;
};

const NAME: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };
export const TARGETS_HREF = (b: Business) => `/marketing/settings/targets?biz=${b}`;

export async function capsStatus(business: Business, asOf?: string): Promise<CapsStatus> {
  const t = await resolveTargets(business, asOf);
  const daily = t.values.dailyCapCents && t.values.dailyCapCents > 0 ? t.values.dailyCapCents : null;
  const monthly = !t.assumed.monthlyBudgetCents && t.values.monthlyBudgetCents && t.values.monthlyBudgetCents > 0 ? t.values.monthlyBudgetCents : null;
  const missing: CapsStatus["missing"] = [];
  if (daily == null) missing.push("daily");
  if (monthly == null) missing.push("monthly");
  const what = missing.length === 2 ? "потолок в день на всю рекламу и бюджет на месяц" : missing[0] === "daily" ? "потолок в день на всю рекламу" : "бюджет на месяц";
  const text = missing.length
    ? `Чтобы разрешить панели менять рекламу ${NAME[business]}, задайте ${what}. Потолок в день — сколько евро можно тратить на все объявления вместе: больше панель не поднимет. Без этого включить нельзя. Задайте в «Цели и бюджет».`
    : null;
  return { business, ok: missing.length === 0, dailyCents: daily, monthlyCents: monthly, missing, text };
}

/** Бизнесы, которых касается включение: у кабинета без привязки — оба. */
export async function businessesOfAccount(accountId: string): Promise<Business[]> {
  const [a] = await db().select({ b: schema.adAccounts.defaultBusiness }).from(schema.adAccounts).where(eq(schema.adAccounts.id, accountId));
  return a?.b ? [a.b] : ["polar", "homestory"];
}

/** Кидает понятную ошибку, если у какого-то из бизнесов потолки не заданы. */
export async function assertCapsToEnable(businesses: Business[]): Promise<void> {
  const bad: CapsStatus[] = [];
  for (const b of [...new Set(businesses)]) { const c = await capsStatus(b); if (!c.ok) bad.push(c); }
  if (bad.length) throw new UserError(bad.map((c) => c.text).join(" "), 409);
}

/** Строка про потолки для экрана подключений: «Потолок в день 100 €, бюджет на месяц 1 000 €» или чего не хватает. */
export function capsLine(c: CapsStatus): string {
  return c.ok ? `${NAME[c.business]}: потолок в день ${fmtMoney(c.dailyCents!)}, бюджет на месяц ${fmtMoney(c.monthlyCents!)}.` : `${NAME[c.business]}: ${c.missing.map((m) => (m === "daily" ? "не задан потолок в день" : "не задан бюджет на месяц")).join(", ")}.`;
}

/** Бизнесы с рекламным кабинетом, у которых включаем действия. */
async function businessesWithCabinets(): Promise<Business[]> {
  const rows = await db().select({ b: schema.adAccounts.defaultBusiness }).from(schema.adAccounts).where(and(eq(schema.adAccounts.syncEnabled, true)));
  const set = new Set<Business>();
  for (const r of rows) { if (r.b) set.add(r.b); else { set.add("polar"); set.add("homestory"); } }
  return [...set];
}

/**
 * Включить или выключить действия в кабинетах (`ads.actions`; Google отдельно). Только владелец. Выключить можно всегда;
 * включить — только когда у каждого бизнеса с кабинетом заданы оба потолка (S5). Это единственная кнопка включения в панели.
 */
export async function setAdsActionsEnabled(s: Pick<Session, "userId" | "role">, on: boolean, o: { google?: boolean } = {}): Promise<{ on: boolean }> {
  if (s.role !== "owner") throw new UserError("Действия в кабинетах включает только владелец.", 403);
  if (on) {
    const biz = await businessesWithCabinets();
    if (!biz.length) throw new UserError("Сначала подключите рекламный кабинет: включать пока нечего.", 409);
    await assertCapsToEnable(biz);
  }
  await withTx(async (tx) => { await mutate(tx, { entityType: "ads_actions_switch", entityId: "ads.actions", actor: userActor(s.userId), changes: { on: [null, on] } }); });
  await setFeatureFlag("ads.actions", on);
  if (o.google !== undefined) await setFeatureFlag("ads.actions.google", on && o.google);
  return { on };
}
