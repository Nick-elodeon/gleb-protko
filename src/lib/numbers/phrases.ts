import { t, intlLocale } from "@/i18n";

/** A number never stands alone (W2-RULES): «3 новые заявки», «2 клиента должны». Pure, Russian plural forms. */
export const plural = (n: number, one: string, few: string, many: string): string => {
  const a = Math.abs(n), m = a % 100, d = a % 10;
  return m >= 11 && m <= 14 ? many : d === 1 ? one : d >= 2 && d <= 4 ? few : many;
};
const fmt = (n: number) => n.toLocaleString(intlLocale());

/** «3 новые заявки» (new people in the CRM, any channel). */
export const leadsPhrase = (n: number): string => t("numbers.phrase.leads", { n: fmt(n), k: n });
/** «2 клиента должны». */
export const clientsOwePhrase = (n: number): string => t("numbers.phrase.clientsOwe", { n: fmt(n), k: n });
/** «5 заказов», «1 счёт». */
export const ordersPhrase = (n: number): string => t("numbers.phrase.orders", { n: fmt(n), k: n });
export const invoicesPhrase = (n: number): string => t("numbers.phrase.invoices", { n: fmt(n), k: n });
export const paymentsPhrase = (n: number): string => t("numbers.phrase.payments", { n: fmt(n), k: n });
/** «3 заявки с рекламы» (deals with an advertising label). */
export const adLeadsPhrase = (n: number): string => t("numbers.phrase.adLeads", { n: fmt(n), k: n });
