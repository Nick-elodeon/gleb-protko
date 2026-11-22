/** The owner's words for the steps and errors of the Altegio import (i18n `altegio.step.*`, `altegio.err.*`; literal keys for the checks). */
import { t } from "@/i18n";

const STEP: Record<string, () => string> = {
  directory: () => t("altegio.step.directory"), location: () => t("altegio.step.location"), accounts: () => t("altegio.step.accounts"),
  payment_methods: () => t("altegio.step.paymentMethods"), expense_items: () => t("altegio.step.expenseItems"), service_categories: () => t("altegio.step.serviceCategories"),
  resources: () => t("altegio.step.resources"), services: () => t("altegio.step.services"), staff: () => t("altegio.step.staff"),
  membership_types: () => t("altegio.step.membershipTypes"), gift_card_types: () => t("altegio.step.giftCardTypes"), products: () => t("altegio.step.products"),
  clients: () => t("altegio.step.clients"), client_stats: () => t("altegio.step.clientStats"), records: () => t("altegio.step.records"),
  loyalty: () => t("altegio.step.loyalty"), loyalty_history: () => t("altegio.step.loyaltyHistory"), transactions: () => t("altegio.step.transactions"),
  goods: () => t("altegio.step.goods"), finish: () => t("altegio.step.finish"),
};
const ERR: Record<string, () => string> = {
  auth: () => t("altegio.err.auth"), forbidden: () => t("altegio.err.forbidden"), not_found: () => t("altegio.err.notFound"), rate: () => t("altegio.err.rate"),
  server: () => t("altegio.err.server"), network: () => t("altegio.err.network"), bad: () => t("altegio.err.bad"), internal: () => t("altegio.err.internal"),
  not_connected: () => t("altegio.err.notConnected"),
};

export const stepWords = (step: string): string => (STEP[step] ?? STEP.directory)();
export const errWords = (code: string): string => (ERR[code] ?? ERR.internal)();
/** «Клиенты: Altegio не дал доступ …». */
export const errorLine = (e: { step: string; code: string }): string => t("altegio.err.line", { what: stepWords(e.step), why: errWords(e.code) });
