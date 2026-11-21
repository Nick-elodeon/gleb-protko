/**
 * «Цена заявки» (B6): spend ÷ leads only when both are of the SAME period and scope, and only when there are enough leads.
 * `value` is null with a `reason` otherwise («2 заявки · цену покажем от 5»); never a price made of Meta+Google money and one CRM deal.
 */
import { comparable, type Num } from "./types";
import { t } from "@/i18n";

/** Below this many CRM leads a price is noise (question to the owner, Q4). */
export const MIN_LEADS_FOR_COST = 5;
/** Above this share of leads that cannot be tied to a channel the price is not shown. */
export const MAX_UNLINKED_SHARE = 0.4;

export function costPerLead(spend: Num, leads: Num, opts: { minLeads?: number; unlinkedShare?: number | null; source?: string } = {}): Num {
  const base = { unit: "eur" as const, period: spend.period, scope: spend.scope, source: opts.source ?? `${spend.source} ÷ ${leads.source}`, parts: [spend, leads] };
  const min = opts.minLeads ?? MIN_LEADS_FOR_COST;
  if (spend.unit !== "eur" || leads.unit !== "count") return { ...base, value: null, reason: t("numbers.cost.units") };
  if (!comparable(spend, leads)) return { ...base, value: null, reason: t("numbers.cost.mismatch") };
  if (spend.value == null || leads.value == null) return { ...base, value: null, reason: t("numbers.cost.noData") };
  if (leads.value < min) return { ...base, value: null, reason: t("numbers.cost.fewLeads", { n: leads.value, min }) };
  if (opts.unlinkedShare != null && opts.unlinkedShare > MAX_UNLINKED_SHARE) return { ...base, value: null, reason: t("numbers.cost.unlinked") };
  if (spend.value <= 0) return { ...base, value: null, reason: t("numbers.cost.noSpend") };
  return { ...base, value: Math.round(spend.value / leads.value) };
}

/** The reason as a short owner phrase for the caption of a price that is not shown. */
export const costReasonText = (n: Num): string | null => (n.value == null ? n.reason ?? null : null);
