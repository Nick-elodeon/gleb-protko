/**
 * «Деньги маркетинга» (M1-8; 12-ux-screens §5, 10 §4.1): one month of one business in money.
 *   - Spend = ad platforms (API/CSV through `repo.ts`) + manual Google entries + marketing expenses that are NOT an invoice of the platform
 *     itself (`expenses.platform_invoice`), each platform figure with VAT (`vat.ts`). A marketing expense that looks like a platform invoice
 *     but is not marked produces a «посчитано дважды?» hint instead of a silent double count.
 *   - Revenue = net of PVN, from `payments` of NEW clients of the month (`crm-funnel.ts`); `bookings.amount` is never added.
 *   - Result = revenue − spend. Margin / profit only when the owner has answered the margin question (A3/A6); otherwise the line says so.
 *   - MER = new-client revenue / total marketing spend.
 *   - Sources table always has the row «Не определён»: unattributed is a number, not a hidden remainder.
 *   - The share of conversions skipped for lack of consent is shown next to conversions (P2-18); no conversion log yet → «ещё не подключено».
 * Rights: the caller (page/API) checks `ads.read` for every business in the scope; this module only reads what it is given.
 */
import { and, eq, gte, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { adScope, adsCampaignDays, adsLastDay } from "../ads/repo";
import { resolveTargets } from "./targets";
import { newClientRevenue, netPayments, paidAndRevenue } from "./crm-funnel";
import { manualSpendInRange } from "./manual-spend";
import { pacing, monthDays, type Pacing, type DayWeights } from "./pacing";
import { withVat, e3Enabled, DEFAULT_VAT_PCT, type VatSettings } from "./vat";
import { normalizeSource, SOURCE_KEYS, SOURCE_LABEL, VIA_LABEL, type SourceKey } from "./attribution-normalize";
import { declaredByContact } from "./how-found";
import { dayShift } from "./period";
import { TZ, ymd } from "../time";

const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);
export const PLATFORM_LABEL: Record<string, string> = { meta: "Meta (Facebook, Instagram)", google: "Google Ads", other: "Другое" };

export type PlatformSpend = { platform: string; label: string; rawCents: number; vatCents: number; cents: number; origin: "api" | "csv" | "manual" | "none"; manualUntil: string | null; vatAssumed: boolean; vatIncluded: boolean };
export type DoubleCount = { id: string; supplier: string; amountCents: number; spentOn: string | null };
export type SourceRow = { key: SourceKey; label: string; leads: number; paid: number; revenueCents: number; spendCents: number | null; costPerLeadCents: number | null; viaTracked: number; viaDeclared: number; note: string };
export type ConsentShare = { state: "not_connected" | "ok"; total: number; skipped: number; share: number | null; text: string };

export type BizMoney = {
  business: Business;
  month: string; from: string; to: string;
  spend: { platforms: PlatformSpend[]; adsCents: number; otherCents: number; totalCents: number; vatCents: number; vatPct: number; vatAssumed: boolean; doubleCount: DoubleCount[] };
  budgetCents: number | null; budgetAssumed: boolean;
  pacing: Pacing;
  revenue: { newClients: number; paidClients: number; cents: number };
  merX: number | null;
  resultCents: number;
  margin: { pct: number; profitCents: number } | null;
  marginNote: string;
  sources: SourceRow[];
  consent: ConsentShare;
  e3: { enabled: boolean; text: string };
  payers: { platform: string; payerEntity: string; vatIncludedInSpend: boolean | null }[];
  settings: { vatNonrecoverablePct: number | null; sameLegalEntity: boolean | null; legalEntity: string | null };
};

export type MoneyScreen = { month: string; label: string; today: string; businesses: BizMoney[]; total: Pick<BizMoney, "spend" | "revenue" | "resultCents" | "merX"> | null };

const monthLabel = (m: string) => new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
export const isMonth = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

// ------------------------------------------------------------------ pieces

export async function loadMoneySettings(business: Business): Promise<VatSettings & { legalEntity: string | null; vatIncluded: Record<string, boolean | null> }> {
  const [r] = await db().select().from(schema.marketingMoneySettings).where(eq(schema.marketingMoneySettings.business, business));
  return { vatNonrecoverablePct: r?.vatNonrecoverablePct ?? null, sameLegalEntity: r?.sameLegalEntity ?? null, legalEntity: r?.legalEntity ?? null, vatIncluded: r?.vatIncluded ?? {} };
}

type Payer = { platform: string; payerEntity: string; vatIncludedInSpend: boolean | null };
/** Who pays Meta: `ad_accounts.payer_entity` of the cabinets bound to the business (the Meta lane owns it); «НДС уже в цифре» comes from the money settings. */
async function loadPayers(business: Business, settings: { vatIncluded: Record<string, boolean | null> }): Promise<Payer[]> {
  const A = schema.adAccounts;
  const rows = await db().select({ payer: A.payerEntity }).from(A).where(and(eq(A.platform, "meta"), eq(A.defaultBusiness, business), isNotNull(A.payerEntity))).orderBy(A.externalId);
  const out: Payer[] = [];
  const metaPayer = rows.map((r) => r.payer).find((x) => x) ?? "";
  if (metaPayer || settings.vatIncluded.meta != null) out.push({ platform: "meta", payerEntity: metaPayer, vatIncludedInSpend: settings.vatIncluded.meta ?? null });
  for (const [platform, v] of Object.entries(settings.vatIncluded)) if (platform !== "meta" && v != null) out.push({ platform, payerEntity: "", vatIncludedInSpend: v });
  return out;
}

async function platformSpend(business: Business, from: string, to: string, vat: VatSettings, payers: Payer[]): Promise<PlatformSpend[]> {
  const scope = adScope({ businesses: [business] }, business);
  const [days, last] = await Promise.all([adsCampaignDays(scope, from, to), adsLastDay(scope, "meta")]);
  const by = new Map<string, number>();
  for (const d of days) by.set(d.platform, (by.get(d.platform) ?? 0) + d.spendCents);
  const manualGoogle = await manualSpendInRange(business, "google", from, to);
  const out: PlatformSpend[] = [];
  const platforms = new Set<string>(["meta", "google", ...by.keys()]);
  for (const p of platforms) {
    const apiRaw = by.get(p) ?? 0;
    const manual = p === "google" ? manualGoogle.spendCents : 0;
    const raw = apiRaw + manual;
    const payer = payers.find((x) => x.platform === p) ?? null;
    const v = withVat(raw, vat, payer);
    const origin: PlatformSpend["origin"] = apiRaw > 0 ? (p === "google" ? "api" : last.hasApi && p === "meta" ? "api" : "csv") : manual > 0 ? "manual" : "none";
    out.push({ platform: p, label: PLATFORM_LABEL[p] ?? p, rawCents: raw, vatCents: v.vatCents, cents: v.cents, origin, manualUntil: manual > 0 ? manualGoogle.lastTo : null, vatAssumed: raw > 0 && v.assumed, vatIncluded: v.included });
  }
  return out.sort((a, b) => b.cents - a.cents || a.platform.localeCompare(b.platform));
}

const PLATFORM_SUPPLIER = /(?:\bmeta\b|facebook|instagram|google\s*ads|\bgoogle\b|adwords)/i;

async function otherMarketingExpenses(business: Business, from: string, to: string): Promise<{ cents: number; doubleCount: DoubleCount[] }> {
  const E = schema.expenses;
  const rows = await db().select().from(E).where(and(
    eq(E.business, business), eq(E.category, "marketing"), eq(E.status, "confirmed"), isNull(E.voidedAt), eq(E.platformInvoice, false),
    gte(E.spentOn, from), lte(E.spentOn, to),
  ));
  // B4: a marketing expense of a supplier named Meta / Facebook / Google is the platform's own bill: the same money as the cabinet figure, so it is NOT added
  // a second time (it stays in `doubleCount` as a hint «учтено один раз»); the owner can still mark it `platform_invoice` explicitly.
  return {
    cents: rows.filter((r) => !PLATFORM_SUPPLIER.test(r.supplier)).reduce((a, r) => a + r.amountCents, 0),
    doubleCount: rows.filter((r) => PLATFORM_SUPPLIER.test(r.supplier)).map((r) => ({ id: r.id, supplier: r.supplier, amountCents: r.amountCents, spentOn: r.spentOn })),
  };
}

/**
 * Where the conversions went (M6: the journal `conversion_deliveries`). Until a destination has sent anything the share is «ещё не
 * подключено» and no number is invented; `skipped_consent` is shown apart and is not a failure (`13` P2-18).
 */
export async function consentShare(business: Business, from: string, to: string): Promise<ConsentShare> {
  const { consentShare: journal } = await import("../tracking/funnel");
  const j = await journal(business, from, to);
  if (!j.deliveries) return { state: "not_connected", total: 0, skipped: 0, share: null, text: "Отправка конверсий в рекламные кабинеты ещё не подключена (или за период ничего не отправлялось). Когда она заработает, здесь появится доля заявок, которые не отправлены из-за отсутствия согласия." };
  const pct = Math.round((j.share ?? 0) * 100);
  return { state: "ok", total: j.deliveries, skipped: j.skipped, share: j.share, text: `${pct} % конверсий не отправлены: человек не дал согласия на передачу данных. Это не ошибка: так работает закон.` };
}

/** Leads of the month by normalized source (first deal of a contact counts), with paid clients and revenue. */
export async function sourcesTable(business: Business, from: string, to: string, spendBy: { meta: number; google: number }): Promise<SourceRow[]> {
  const D = schema.deals;
  const deals = await db().select({ id: D.id, contactId: D.contactId, source: D.source, campaign: D.campaign, createdAt: D.createdAt }).from(D)
    .where(and(eq(D.business, business), gte(D.createdAt, dayStart(from)), lt(D.createdAt, dayStart(dayShift(to, 1))))).orderBy(D.createdAt);
  const declared = await declaredByContact(business);
  const per = new Map<SourceKey, { contacts: Set<string>; tracked: number; declared: number }>();
  for (const k of SOURCE_KEYS) per.set(k, { contacts: new Set(), tracked: 0, declared: 0 });
  const seen = new Set<string>();
  for (const d of deals) {
    if (seen.has(d.contactId)) continue;
    seen.add(d.contactId);
    const r = normalizeSource({ channel: d.source, campaign: d.campaign, howFound: declared.get(d.contactId) ?? null });
    const slot = per.get(r.key)!;
    slot.contacts.add(d.contactId);
    if (r.via === "tracked") slot.tracked++; else if (r.via === "declared") slot.declared++;
  }
  const rows: SourceRow[] = [];
  for (const k of SOURCE_KEYS) {
    const slot = per.get(k)!;
    const ids = [...slot.contacts];
    const pay = ids.length ? paidAndRevenue(await netPayments(business, from, to, ids)) : { paid: 0, revenueCents: 0 };
    const spend = k === "meta" ? spendBy.meta : k === "google" ? spendBy.google : null;
    rows.push({
      key: k, label: SOURCE_LABEL[k], leads: ids.length, paid: pay.paid, revenueCents: pay.revenueCents, spendCents: spend,
      costPerLeadCents: spend != null && ids.length ? Math.round(spend / ids.length) : null, viaTracked: slot.tracked, viaDeclared: slot.declared,
      note: k === "unknown" ? "Заявки, у которых нет метки и клиент не назвал источник. Это число, а не остаток: оно уменьшается, когда спрашиваем «Откуда узнали?»." : slot.declared ? `${VIA_LABEL.declared}: ${slot.declared}, ${VIA_LABEL.tracked}: ${slot.tracked}` : "",
    });
  }
  return rows;
}

// ------------------------------------------------------------------ one business

export type MoneyOptions = { weights?: DayWeights };

export async function loadBizMoney(business: Business, month: string, today: string, o: MoneyOptions = {}): Promise<BizMoney> {
  const days = monthDays(month);
  const monthEnd = days[days.length - 1];
  const yesterday = dayShift(today, -1);
  const to = month === today.slice(0, 7) ? (yesterday < days[0] ? days[0] : yesterday) : month < today.slice(0, 7) ? monthEnd : days[0];
  const from = days[0];
  const settings = await loadMoneySettings(business);
  const [payers, targets] = await Promise.all([loadPayers(business, settings), resolveTargets(business, to)]);
  const [platforms, other, rev, consent] = await Promise.all([
    platformSpend(business, from, to, settings, payers), otherMarketingExpenses(business, from, to), newClientRevenue(business, from, to), consentShare(business, from, to),
  ]);
  const adsCents = platforms.reduce((a, p) => a + p.cents, 0);
  const totalCents = adsCents + other.cents;
  const vatCents = platforms.reduce((a, p) => a + p.vatCents, 0);
  const meta = platforms.find((p) => p.platform === "meta")?.cents ?? 0, google = platforms.find((p) => p.platform === "google")?.cents ?? 0;
  const sources = await sourcesTable(business, from, to, { meta, google });
  const budget = targets.values.monthlyBudgetCents;
  const noDataYet = month > today.slice(0, 7);
  const pace = pacing({ month, today, budgetCents: budget, spentCents: totalCents, weights: o.weights });
  const marginAnswered = targets.values.marginPct != null && !targets.assumed.marginPct;
  const margin = marginAnswered ? { pct: targets.values.marginPct!, profitCents: Math.round((rev.revenueCents * targets.values.marginPct!) / 100) - totalCents } : null;
  const other2 = await loadMoneySettingsFor(business === "polar" ? "homestory" : "polar");
  const e3 = e3Enabled(settings, other2);
  return {
    business, month, from, to,
    spend: { platforms, adsCents, otherCents: other.cents, totalCents, vatCents, vatPct: settings.vatNonrecoverablePct ?? DEFAULT_VAT_PCT, vatAssumed: platforms.some((p) => p.vatAssumed), doubleCount: other.doubleCount },
    budgetCents: budget, budgetAssumed: targets.assumed.monthlyBudgetCents,
    pacing: noDataYet ? { ...pace, status: "no_data", text: "Этот месяц ещё не начался." } : targets.assumed.monthlyBudgetCents ? { ...pace, text: `${pace.text} Бюджет здесь допущение: задайте свой в целях.` } : pace,
    revenue: { newClients: rev.clients, paidClients: rev.paid, cents: rev.revenueCents },
    merX: totalCents > 0 ? Math.round((rev.revenueCents / totalCents) * 100) / 100 : null,
    resultCents: rev.revenueCents - totalCents,
    margin,
    marginNote: marginAnswered ? "Прибыль = выручка × маржа − расход." : "Маржа не задана: прибыль не считаем, чтобы не выдумывать. Укажите её в целях.",
    sources, consent,
    e3: { enabled: e3, text: e3 ? "Оба бизнеса — одно юрлицо: перенос расходов между ними разрешён." : "Перенос расходов между бизнесами выключен: юрлица разные или ответ ещё не дан." },
    payers: payers.map((p) => ({ platform: p.platform, payerEntity: p.payerEntity, vatIncludedInSpend: p.vatIncludedInSpend })),
    settings: { vatNonrecoverablePct: settings.vatNonrecoverablePct, sameLegalEntity: settings.sameLegalEntity, legalEntity: settings.legalEntity },
  };
}
async function loadMoneySettingsFor(b: Business) { return loadMoneySettings(b); }

// ------------------------------------------------------------------ the screen

export async function loadMoney(s: Session, businesses: Business[], month: string, today = ymd(new Date()), o: MoneyOptions = {}): Promise<MoneyScreen> {
  const biz = businesses.filter((b) => s.businesses.includes(b));
  for (const b of biz) assertCan(s, "ads.read", { business: b }, "Деньги маркетинга видят владелец и менеджер этого бизнеса.");
  const m = isMonth(month) ? month : today.slice(0, 7);
  const list = await Promise.all(biz.map((b) => loadBizMoney(b, m, today, o)));
  let total: MoneyScreen["total"] = null;
  if (list.length > 1) {
    const spend = list.reduce((a, x) => ({
      platforms: [], adsCents: a.adsCents + x.spend.adsCents, otherCents: a.otherCents + x.spend.otherCents, totalCents: a.totalCents + x.spend.totalCents, vatCents: a.vatCents + x.spend.vatCents,
      vatPct: x.spend.vatPct, vatAssumed: a.vatAssumed || x.spend.vatAssumed, doubleCount: [...a.doubleCount, ...x.spend.doubleCount],
    }), { platforms: [], adsCents: 0, otherCents: 0, totalCents: 0, vatCents: 0, vatPct: DEFAULT_VAT_PCT, vatAssumed: false, doubleCount: [] } as BizMoney["spend"]);
    const revenue = list.reduce((a, x) => ({ newClients: a.newClients + x.revenue.newClients, paidClients: a.paidClients + x.revenue.paidClients, cents: a.cents + x.revenue.cents }), { newClients: 0, paidClients: 0, cents: 0 });
    total = { spend, revenue, resultCents: revenue.cents - spend.totalCents, merX: spend.totalCents > 0 ? Math.round((revenue.cents / spend.totalCents) * 100) / 100 : null };
  }
  return { month: m, label: monthLabel(m), today, businesses: list, total };
}
