import type { Business, Order } from "../db/schema";

export type Stage = { key: string; label: string; slaDays?: number };
export type Pipeline = { key: string; business: Business; label: string; stages: Stage[] };

/** Deal pipelines per business (stage keys are stored on the deal). */
export const PIPELINES: Pipeline[] = [
  { key: "hs_sewing", business: "homestory", label: "Пошив штор", stages: [
    { key: "lead", label: "Лид", slaDays: 1 }, { key: "measure_set", label: "Замер назначен", slaDays: 5 },
    { key: "measured", label: "Замер выполнен", slaDays: 2 }, { key: "quote", label: "КП отправлено", slaDays: 10 },
    { key: "prepaid", label: "Предоплата", slaDays: 1 },
  ] },
  { key: "hs_cleaning", business: "homestory", label: "Химчистка", stages: [
    { key: "request", label: "Заявка", slaDays: 1 }, { key: "estimate", label: "Оценка отправлена", slaDays: 2 },
    { key: "pickup_set", label: "Забор назначен", slaDays: 3 },
  ] },
  { key: "polar_sales", business: "polar", label: "Polar: продажи", stages: [
    { key: "interest", label: "Интерес", slaDays: 1 }, { key: "first_booked", label: "Первая запись", slaDays: 7 },
    { key: "first_visit", label: "Первый визит", slaDays: 5 }, { key: "second_visit", label: "Второй визит", slaDays: 14 },
    { key: "package_offer", label: "Пакет предложен", slaDays: 7 },
  ] },
  { key: "polar_tubs", business: "polar", label: "Домашние купели", stages: [
    { key: "request", label: "Запрос", slaDays: 1 }, { key: "consult", label: "Консультация", slaDays: 5 },
    { key: "quote", label: "КП", slaDays: 10 }, { key: "prepaid", label: "Предоплата", slaDays: 2 },
    { key: "delivery", label: "Доставка", slaDays: 14 }, { key: "install", label: "Монтаж", slaDays: 3 },
    { key: "service", label: "Сервис", slaDays: 30 },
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
  { key: "new", label: "Новый", kinds: ["cleaning", "sewing"], slaDays: 1 },
  { key: "measure", label: "Замер", kinds: ["sewing"], slaDays: 5 },
  { key: "quote", label: "КП", kinds: ["sewing"], slaDays: 5 },
  { key: "prepaid", label: "Предоплата", kinds: ["sewing"], slaDays: 2 },
  { key: "pickup", label: "Забор", kinds: ["cleaning"], slaDays: 3 },
  { key: "in_work", label: "В работе", kinds: ["cleaning", "sewing"], slaDays: 14 },
  { key: "ready", label: "Готово", kinds: ["cleaning", "sewing"], slaDays: 3 },
  { key: "delivery", label: "Доставка и монтаж", kinds: ["cleaning", "sewing"], slaDays: 3 },
  { key: "done", label: "Закрыт", kinds: ["cleaning", "sewing"], slaDays: 0 },
];
export const ORDER_STAGE_LABEL: Record<Order["stage"], string> = Object.fromEntries(
  [...ORDER_STAGES.map((s) => [s.key, s.label]), ["cancelled", "Отменён"]],
) as Record<Order["stage"], string>;
export const ORDER_KIND_LABEL: Record<Order["kind"], string> = { cleaning: "Химчистка", sewing: "Пошив" };

export const CHANNEL_LABEL: Record<string, string> = {
  instagram: "Instagram", whatsapp: "WhatsApp", telegram: "Telegram", email: "Email", sms: "SMS",
  phone: "Звонок", web: "Сайт", altegio: "Altegio", meta_lead: "Лид-форма Meta",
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
