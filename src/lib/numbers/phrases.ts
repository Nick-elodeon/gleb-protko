/** A number never stands alone (W2-RULES): «3 новые заявки», «2 клиента должны». Pure, Russian plural forms. */
export const plural = (n: number, one: string, few: string, many: string): string => {
  const a = Math.abs(n), m = a % 100, d = a % 10;
  return m >= 11 && m <= 14 ? many : d === 1 ? one : d >= 2 && d <= 4 ? few : many;
};
const fmt = (n: number) => n.toLocaleString("ru-RU");

/** «3 новые заявки» (new people in the CRM, any channel). */
export const leadsPhrase = (n: number): string => `${fmt(n)} ${plural(n, "новая заявка", "новые заявки", "новых заявок")}`;
/** «2 клиента должны». */
export const clientsOwePhrase = (n: number): string => `${fmt(n)} ${plural(n, "клиент должен", "клиента должны", "клиентов должны")}`;
/** «5 заказов», «1 счёт». */
export const ordersPhrase = (n: number): string => `${fmt(n)} ${plural(n, "заказ", "заказа", "заказов")}`;
export const invoicesPhrase = (n: number): string => `${fmt(n)} ${plural(n, "счёт", "счёта", "счетов")}`;
export const paymentsPhrase = (n: number): string => `${fmt(n)} ${plural(n, "платёж", "платежа", "платежей")}`;
/** «3 заявки с рекламы» (deals with an advertising label). */
export const adLeadsPhrase = (n: number): string => `${fmt(n)} ${plural(n, "заявка с рекламы", "заявки с рекламы", "заявок с рекламы")}`;
