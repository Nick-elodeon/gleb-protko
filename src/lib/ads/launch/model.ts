/**
 * Запуск рекламы из панели: чистая модель (без базы, без сети, без часов). Перенос идеи Social Assist (план W5/W6: «всё создаётся на паузе,
 * запуск одним осознанным нажатием, жёсткие лимиты бюджета») на правила панели:
 *   - что можно создать (`SpecInput`, `specProblems`): одна кампания → одна группа → одно объявление с картинкой, цель «Переходы» или «Охват»;
 *   - деньги (`planLaunch`): дневной бюджет кампании складывается с суммой дневных бюджетов бизнеса и не должен превысить «потолок в день»;
 *     весь срок (бюджет × дни) не должен вывести месяц за «бюджет на месяц»; только евро; без потолков — нельзя;
 *   - режим кабинета: «Выключено» — нельзя; «Только тест» — тестовый кабинет или не больше 5 € в день; «Боевой» — по потолкам;
 *   - аварийный стоп включён — нельзя ни создать, ни запустить;
 *   - что именно уйдёт в Meta (`campaignParams` … `adParams`): всё со статусом PAUSED; включение — отдельные вызовы `status=ACTIVE`.
 * Поля Graph, помеченные [П], сверяются на живом кабинете перед первым боевым запуском (тест-кабинет / тест-кампания).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AdsLaunchCta, AdsLaunchObjective, AdsLaunchSpec } from "@/lib/db/schema";
import { TEST_CAMPAIGN_MAX_DAILY_CENTS } from "../actions/arming";
import { parseRigaLocal } from "@/lib/time";

export const LAUNCH_CTAS: Record<AdsLaunchCta, string> = { LEARN_MORE: "Подробнее", BOOK_NOW: "Записаться", SIGN_UP: "Зарегистрироваться", CONTACT_US: "Связаться", SHOP_NOW: "Купить" };
export const LAUNCH_OBJECTIVES: Record<AdsLaunchObjective, { label: string; objective: string; goal: string; hint: string }> = {
  traffic: { label: "Переходы на сайт", objective: "OUTCOME_TRAFFIC", goal: "LINK_CLICKS", hint: "Meta ищет тех, кто нажмёт и откроет страницу." },
  awareness: { label: "Охват", objective: "OUTCOME_AWARENESS", goal: "REACH", hint: "Показать рекламу как можно большему числу людей рядом." },
};
/** Longest run of one launch: a forgotten campaign stops by itself. */
export const MAX_RUN_DAYS = 30;
export const MIN_DAILY_CENTS = 100;
export const MAX_DAILY_CENTS = 50_000;
export const CEILING_CURRENCY = "EUR";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Дата в виде ГГГГ-ММ-ДД");
export const SpecInput = z.object({
  objective: z.enum(["traffic", "awareness"]).default("traffic"),
  campaignName: z.string().trim().min(3).max(80),
  primaryText: z.string().trim().min(1, "Напишите текст объявления").max(2000),
  headline: z.string().trim().max(120).default(""),
  description: z.string().trim().max(200).default(""),
  cta: z.enum(["LEARN_MORE", "BOOK_NOW", "SIGN_UP", "CONTACT_US", "SHOP_NOW"]).default("LEARN_MORE"),
  link: z.string().trim().max(1000),
  imageAssetId: z.string().uuid("Выберите картинку"),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(10).default(["LV"]),
  radius: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), km: z.number().min(1).max(80), label: z.string().max(80).default("") }).nullable().default(null),
  ageMin: z.number().int().min(18).max(65).default(18),
  ageMax: z.number().int().min(18).max(65).default(65),
  genders: z.array(z.enum(["male", "female"])).max(2).default([]),
  dailyBudgetCents: z.number().int().min(1).max(MAX_DAILY_CENTS),
  startDate: day,
  endDate: day,
  beneficiary: z.string().trim().max(120).default(""),
  payer: z.string().trim().max(120).default(""),
});
export type SpecInput = z.input<typeof SpecInput>;

export const specHash = (s: AdsLaunchSpec): string => createHash("sha1").update(JSON.stringify(s)).digest("hex").slice(0, 16);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
export const runDays = (s: Pick<AdsLaunchSpec, "startDate" | "endDate">) => Math.max(0, daysBetween(s.startDate, s.endDate));
export const maxSpendCents = (s: Pick<AdsLaunchSpec, "startDate" | "endDate" | "dailyBudgetCents">) => s.dailyBudgetCents * runDays(s);
export const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",").replace(",00", "")} €`;

/** Problems of the spec itself (empty = can be sent for a decision). `today` is the Riga day. */
export function specProblems(s: AdsLaunchSpec, today: string): string[] {
  const p: string[] = [];
  let u: URL | null = null;
  try { u = new URL(s.link); } catch { p.push("Ссылка указана неверно."); }
  if (u && u.protocol !== "https:") p.push("Ссылка должна открываться по https://.");
  if (s.dailyBudgetCents < MIN_DAILY_CENTS) p.push(`Бюджет в день меньше ${eur(MIN_DAILY_CENTS)}: Meta такой не примет.`);
  if (s.startDate < today) p.push("Дата начала уже прошла.");
  if (s.endDate < s.startDate) p.push("Дата окончания раньше начала.");
  else if (runDays(s) > MAX_RUN_DAYS) p.push(`Срок не больше ${MAX_RUN_DAYS} дней: потом можно запустить снова.`);
  if (s.ageMin > s.ageMax) p.push("Возраст «от» больше, чем «до».");
  if (!s.radius && !s.countries.length) p.push("Выберите страну или круг на карте.");
  if (!s.pageId) p.push("У бизнеса нет подключённой страницы Facebook: подключите её в «Подключениях».");
  if (!s.beneficiary.trim() || !s.payer.trim()) p.push("Укажите, кого рекламируем и кто платит (требование ЕС для рекламы в Латвии).");
  if (!s.primaryText.trim()) p.push("Пустой текст объявления.");
  return p;
}

export type LaunchMode = "off" | "test" | "live";
export type PlanLaunchInput = {
  spec: AdsLaunchSpec;
  currency: string;
  mode: LaunchMode;
  isTestAccount: boolean;
  stopped: boolean;
  /** Owner caps of the business (null = not set). */
  ceilingDailyCents: number | null;
  monthlyBudgetCents: number | null;
  /** Sum of daily budgets of the active objects of the business now. */
  businessDailyCents: number;
  /** Spend of the business since the 1st of the current month (cents). */
  monthSpentCents: number;
  /** The launch is being switched on (spend starts) rather than created paused. */
  activating: boolean;
  today: string;
};
export type LaunchPlan = { blockers: string[]; warnings: string[]; maxSpendCents: number; isTest: boolean; days: number };

/** Days of the run in each calendar month: «2026-12» → 12. */
export function daysPerMonth(s: Pick<AdsLaunchSpec, "startDate" | "endDate">): Map<string, number> {
  const out = new Map<string, number>();
  const n = runDays(s);
  for (let i = 0; i < n && i <= MAX_RUN_DAYS + 31; i++) {
    const d = new Date(Date.parse(`${s.startDate}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 7);
    out.set(d, (out.get(d) ?? 0) + 1);
  }
  return out;
}

export function planLaunch(i: PlanLaunchInput): LaunchPlan {
  const s = i.spec, blockers: string[] = [], warnings: string[] = [];
  const days = runDays(s), max = maxSpendCents(s);
  if (i.stopped) blockers.push("Включён аварийный стоп: новую рекламу создавать и включать нельзя. Снять стоп может владелец.");
  if (i.mode === "off") blockers.push("Изменения в этом кабинете выключены: владелец включает режим «Только тест» или «Боевой» в «Подключениях».");
  const smallTest = s.dailyBudgetCents <= TEST_CAMPAIGN_MAX_DAILY_CENTS;
  if (i.mode === "test" && !i.isTestAccount && !smallTest) blockers.push(`Кабинет в режиме «Только тест»: можно запустить не больше ${eur(TEST_CAMPAIGN_MAX_DAILY_CENTS)} в день. Для большего бюджета владелец переключает кабинет на «Боевой».`);
  if (i.currency.toUpperCase() !== CEILING_CURRENCY) blockers.push(`Кабинет в валюте ${i.currency.toUpperCase()}: потолки заданы в евро, запуск отсюда невозможен.`);
  if (i.ceilingDailyCents == null) blockers.push("Не задан потолок в день на всю рекламу бизнеса: задайте его в «Цели и бюджет».");
  else if (i.businessDailyCents + s.dailyBudgetCents > i.ceilingDailyCents) {
    blockers.push(`С новой кампанией реклама бизнеса будет стоить ${eur(i.businessDailyCents + s.dailyBudgetCents)} в день — больше потолка ${eur(i.ceilingDailyCents)}. Уменьшите бюджет или поднимите потолок.`);
  }
  if (i.monthlyBudgetCents == null) blockers.push("Не задан бюджет на месяц: задайте его в «Цели и бюджет».");
  else {
    for (const [month, n] of daysPerMonth(s)) {
      const spentBefore = month === i.today.slice(0, 7) ? i.monthSpentCents : 0;
      const add = n * s.dailyBudgetCents;
      if (spentBefore + add > i.monthlyBudgetCents) {
        blockers.push(`${month}: уже потрачено ${eur(spentBefore)}, новая кампания добавит до ${eur(add)} — больше бюджета месяца ${eur(i.monthlyBudgetCents)}.`);
      }
    }
  }
  if (i.activating && s.endDate < i.today) blockers.push("Срок кампании уже закончился: подготовьте новую.");
  if (s.startDate < i.today && !i.activating) warnings.push("Дата начала прошла: Meta начнёт показ с момента запуска.");
  warnings.push(`Кампания закончится сама ${s.endDate}: больше ${eur(max)} за весь срок она не потратит.`);
  if (i.mode === "test" || i.isTestAccount) warnings.push("Тестовый запуск: кабинет в режиме «Только тест».");
  return { blockers, warnings, maxSpendCents: max, isTest: i.isTestAccount || i.mode === "test", days };
}

// ------------------------------------------------------------------ what goes to Meta (all PAUSED)

/** Amount in 1/100 → Meta minor units (EUR: the same). */
const minor = (cents: number) => String(Math.round(cents));
/** Riga midnight of `startDate` / 23:59:59 of `endDate` as an exact instant. */
export const startInstant = (s: Pick<AdsLaunchSpec, "startDate">, now: Date) => {
  const t = parseRigaLocal(`${s.startDate}T00:00`);
  return t.getTime() < now.getTime() + 5 * 60_000 ? new Date(now.getTime() + 5 * 60_000) : t;
};
export const endInstant = (s: Pick<AdsLaunchSpec, "endDate">) => parseRigaLocal(`${s.endDate}T23:59:59`);

export function campaignParams(s: AdsLaunchSpec): Record<string, string> {
  return {
    name: s.campaignName, objective: LAUNCH_OBJECTIVES[s.objective].objective, status: "PAUSED", buying_type: "AUCTION",
    special_ad_categories: JSON.stringify([]),
    // [П] v24+: a campaign without its own budget (the budget is on the ad set) says whether ad sets may share it
    is_adset_budget_sharing_enabled: "false",
  };
}

export function targetingOf(s: AdsLaunchSpec): Record<string, unknown> {
  const geo = s.radius
    ? { custom_locations: [{ latitude: s.radius.lat, longitude: s.radius.lng, radius: Math.round(s.radius.km), distance_unit: "kilometer" }], location_types: ["home", "recent"] }
    : { countries: s.countries, location_types: ["home", "recent"] };
  const t: Record<string, unknown> = { geo_locations: geo, age_min: s.ageMin, age_max: s.ageMax, targeting_automation: { advantage_audience: 0 } };
  if (s.genders.length === 1) t.genders = [s.genders[0] === "male" ? 1 : 2];
  return t;
}

export function adsetParams(s: AdsLaunchSpec, campaignId: string, now: Date): Record<string, string> {
  const o = LAUNCH_OBJECTIVES[s.objective];
  const p: Record<string, string> = {
    name: `${s.campaignName} · группа`, campaign_id: campaignId, status: "PAUSED", daily_budget: minor(s.dailyBudgetCents),
    billing_event: "IMPRESSIONS", optimization_goal: o.goal, bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    start_time: startInstant(s, now).toISOString(), end_time: endInstant(s).toISOString(),
    targeting: JSON.stringify(targetingOf(s)),
    // EU DSA: who the ad is about and who pays [П]
    dsa_beneficiary: s.beneficiary, dsa_payor: s.payer,
  };
  if (s.objective === "traffic") p.destination_type = "WEBSITE";
  return p;
}

export function creativeParams(s: AdsLaunchSpec, imageHash: string): Record<string, string> {
  // the query (UTM + {{campaign.id}} macros) goes to `url_tags`: Meta fills the macros there [П]
  const q = s.link.indexOf("?");
  const base = q >= 0 ? s.link.slice(0, q) : s.link, tags = q >= 0 ? s.link.slice(q + 1) : "";
  const link: Record<string, unknown> = { link: base, message: s.primaryText, image_hash: imageHash, call_to_action: { type: s.cta, value: { link: base } } };
  if (s.headline) link.name = s.headline;
  if (s.description) link.description = s.description;
  const story: Record<string, unknown> = { page_id: s.pageId, link_data: link };
  if (s.instagramUserId) story.instagram_user_id = s.instagramUserId; // [П] v22+: instagram_user_id (was instagram_actor_id)
  const p: Record<string, string> = { name: `${s.campaignName} · креатив`, object_story_spec: JSON.stringify(story) };
  if (tags) p.url_tags = tags;
  return p;
}

export const adParams = (s: AdsLaunchSpec, adsetId: string, creativeId: string): Record<string, string> =>
  ({ name: `${s.campaignName} · объявление`, adset_id: adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: "PAUSED" });

/** Preview rows for the approval card («было → станет» of a new campaign). */
export function launchRows(s: AdsLaunchSpec, plan: Pick<LaunchPlan, "maxSpendCents" | "days">, o: { activating: boolean; accountName: string }): [string, string][] {
  const where = s.radius ? `${s.radius.label || "круг"}, ${s.radius.km} км` : s.countries.join(", ");
  const who = `${s.ageMin}–${s.ageMax} лет${s.genders.length === 1 ? (s.genders[0] === "male" ? ", мужчины" : ", женщины") : ""}`;
  return [
    ["Что будет", o.activating ? "Кампания включится и начнёт тратить деньги" : "Кампания, группа и объявление создадутся НА ПАУЗЕ: денег не тратят"],
    ["Кабинет", o.accountName],
    ["Цель", LAUNCH_OBJECTIVES[s.objective].label],
    ["Бюджет в день", eur(s.dailyBudgetCents)],
    ["Срок", `${s.startDate} — ${s.endDate} (${plan.days} дн.)`],
    ["Больше всего за срок", eur(plan.maxSpendCents)],
    ["Кому показываем", `${where}; ${who}`],
    ["Текст", s.primaryText.slice(0, 200)],
    ["Ссылка", s.link.slice(0, 200)],
  ];
}
