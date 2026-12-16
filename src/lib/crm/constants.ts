import type { Business, Order } from "../db/schema";
import { t } from "@/i18n";

export type Stage = { key: string; label: string; slaDays?: number };
export type Pipeline = { key: string; business: Business; label: string; stages: Stage[] };

/** Deal pipelines per business (stage keys are stored on the deal). */
export const PIPELINES: Pipeline[] = [
  // «Заказ» (16.12, переезд из Bitrix): Новая → Замер назначен → Смета отправлена → Предоплата → Пошив / заказ у поставщика → Монтаж;
  // исходы «Готово» (выиграна) и «Отказ» (проиграна) — статус сделки, не этап.
  { key: "hs_sewing", business: "homestory", get label() { return t("inbox.pipe.order"); }, stages: [
    { key: "lead", get label() { return t("inbox.stage.new"); }, slaDays: 1 }, { key: "measure_set", get label() { return t("common.constants.zamerNaznachen"); }, slaDays: 5 },
    { key: "quote", get label() { return t("inbox.stage.estimateSent"); }, slaDays: 10 }, { key: "prepaid", get label() { return t("common.constants.predoplata"); }, slaDays: 2 },
    { key: "production", get label() { return t("inbox.stage.production"); }, slaDays: 21 }, { key: "montage", get label() { return t("common.constants.montazh"); }, slaDays: 7 },
  ] },
  { key: "hs_cleaning", business: "homestory", get label() { return t("common.constants.himchistka"); }, stages: [
    { key: "request", get label() { return t("common.constants.zayavka"); }, slaDays: 1 }, { key: "estimate", get label() { return t("common.constants.ocenkaOtpravlena"); }, slaDays: 2 },
    { key: "pickup_set", get label() { return t("common.constants.zaborNaznachen"); }, slaDays: 3 },
  ] },
  { key: "polar_booking", business: "polar", get label() { return t("inbox.pipe.booking"); }, stages: [
    { key: "new", get label() { return t("inbox.stage.new"); }, slaDays: 1 }, { key: "booked", get label() { return t("inbox.stage.booked"); }, slaDays: 7 },
    { key: "visited", get label() { return t("inbox.stage.visited"); }, slaDays: 7 },
  ] },
  { key: "polar_pass", business: "polar", get label() { return t("inbox.pipe.pass"); }, stages: [
    { key: "new", get label() { return t("inbox.stage.new"); }, slaDays: 1 }, { key: "offer", get label() { return t("inbox.stage.offer"); }, slaDays: 5 },
    { key: "paid", get label() { return t("inbox.stage.paid"); }, slaDays: 7 },
  ] },
  { key: "polar_sales", business: "polar", get label() { return t("common.constants.polarProdazhi"); }, stages: [
    { key: "interest", get label() { return t("common.constants.interes"); }, slaDays: 1 }, { key: "first_booked", get label() { return t("common.constants.pervayaZapis"); }, slaDays: 7 },
    { key: "first_visit", get label() { return t("common.constants.pervyyVizit"); }, slaDays: 5 }, { key: "second_visit", get label() { return t("common.constants.vtoroyVizit"); }, slaDays: 14 },
    { key: "package_offer", get label() { return t("common.constants.paketPredlozhen"); }, slaDays: 7 },
  ] },
  { key: "polar_tubs", business: "polar", get label() { return t("inbox.pipe.tubRent"); }, stages: [
    { key: "request", get label() { return t("common.constants.zapros"); }, slaDays: 1 }, { key: "consult", get label() { return t("common.constants.konsultaciya"); }, slaDays: 5 },
    { key: "quote", get label() { return t("common.constants.kp"); }, slaDays: 10 }, { key: "prepaid", get label() { return t("common.constants.predoplata"); }, slaDays: 2 },
    { key: "delivery", get label() { return t("common.constants.dostavka"); }, slaDays: 14 }, { key: "install", get label() { return t("common.constants.montazh"); }, slaDays: 3 },
    { key: "service", get label() { return t("common.constants.servis"); }, slaDays: 30 },
  ] },
];

export function pipelineOf(stageOrPipeline: string, business: Business) {
  return PIPELINES.find((p) => p.business === business && (p.key === stageOrPipeline || p.stages.some((s) => `${p.key}:${s.key}` === stageOrPipeline)));
}
export function stageLabel(stage: string, business: Business) {
  const [pk, sk] = stage.split(":");
  return PIPELINES.find((p) => p.key === pk && p.business === business)?.stages.find((s) => s.key === sk)?.label ?? stage;
}

/** HomeStory order stages; cleaning skips measurement/quote/prepayment, sewing skips pickup. */
export const ORDER_STAGES: { key: Order["stage"]; label: string; kinds: Order["kind"][]; slaDays: number }[] = [
  { key: "new", get label() { return t("common.constants.novyy"); }, kinds: ["cleaning", "sewing"], slaDays: 1 },
  { key: "measure", get label() { return t("common.common.zamer"); }, kinds: ["sewing"], slaDays: 5 },
  { key: "quote", get label() { return t("common.constants.kp"); }, kinds: ["sewing"], slaDays: 5 },
  { key: "prepaid", get label() { return t("common.constants.predoplata"); }, kinds: ["sewing"], slaDays: 2 },
  { key: "pickup", get label() { return t("common.constants.zabor"); }, kinds: ["cleaning"], slaDays: 3 },
  { key: "in_work", get label() { return t("common.constants.vRabote"); }, kinds: ["cleaning", "sewing"], slaDays: 14 },
  { key: "ready", get label() { return t("common.common.gotovo"); }, kinds: ["cleaning", "sewing"], slaDays: 3 },
  { key: "delivery", get label() { return t("common.constants.dostavkaIMontazh"); }, kinds: ["cleaning", "sewing"], slaDays: 3 },
  { key: "done", get label() { return t("common.constants.zakryt"); }, kinds: ["cleaning", "sewing"], slaDays: 0 },
];
/** Подписи этапов заказа на языке запроса: значения читаются при обращении (язык пользователя), а не при загрузке модуля. */
export const ORDER_STAGE_LABEL = new Proxy({} as Record<Order["stage"], string>, {
  get: (_t, k: string) => (k === "cancelled" ? t("common.constants.otmenen") : ORDER_STAGES.find((s) => s.key === k)?.label),
  has: (_t, k: string) => k === "cancelled" || ORDER_STAGES.some((s) => s.key === k),
  ownKeys: () => [...ORDER_STAGES.map((s) => s.key as string), "cancelled"],
  getOwnPropertyDescriptor: (_t, k: string) => ({ enumerable: true, configurable: true, value: k === "cancelled" ? t("common.constants.otmenen") : ORDER_STAGES.find((s) => s.key === k)?.label }),
});
export const ORDER_KIND_LABEL: Record<Order["kind"], string> = { get cleaning() { return t("common.constants.himchistka"); }, get sewing() { return t("common.constants.poshiv"); } };

export const CHANNEL_LABEL: Record<string, string> = {
  instagram: "Instagram", whatsapp: "WhatsApp", telegram: "Telegram", email: "Email", sms: "SMS",
  get phone() { return t("common.constants.zvonok"); }, get web() { return t("common.constants.sayt"); }, altegio: "Altegio", get meta_lead() { return t("common.constants.lidFormaMeta"); }, messenger: "Messenger",
};

/** Default client message per order stage (editable in automations). */
export const ORDER_STAGE_MESSAGE: Partial<Record<Order["stage"], string>> = {
  measure: "Здравствуйте, {имя}! Записали замер на {дата}. Дизайнер привезёт образцы тканей.",
  pickup: "Здравствуйте, {имя}! Заберём шторы {дата}. Пожалуйста, будьте на месте.",
  in_work: "{имя}, заказ №{номер} в работе. Сообщим, как только всё будет готово.",
  ready: "{имя}, ваши шторы готовы! Когда удобно доставить и повесить?",
  delivery: "{имя}, выезжаем к вам {дата}. До встречи!",
  done: "Спасибо, что выбрали HomeStory! Будем рады отзыву: {ссылка}",
};

export function fillTemplate(text: string, vars: Record<string, string | number | undefined>) {
  return text.replace(/\{(имя|дата|номер|ссылка|сумма|адрес)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== "" ? String(vars[k]) : m));
}
