/**
 * «Что дальше» заказа HomeStory (SPEC §3.9). Чистая функция: одинаковый вход → одинаковая кнопка, без ИИ и без БД.
 *
 *   orderNextStep({ kind: "sewing", stage: "measure", measured: false, … }) → { key: "record_measure", label: "Записать замер", … }
 *
 * Девять опорных состояний SPEC: нет замера → «Записать замер»; замер есть, КП нет → «Собрать КП»; КП отправлено, ответа нет ≥3 дней →
 * «Напомнить про КП»; КП принято → «Запросить предоплату»; предоплата есть, ткань не заказана → «Отметить заказ ткани»;
 * ткань пришла → «Передать в пошив»; готово → «Согласовать доставку/монтаж»; монтаж выполнен, долг > 0 → «Получить доплату»;
 * закрыт → «Попросить отзыв». Между ними — состояния ожидания (КП свежее, ткань в пути, в пошиве) со своей кнопкой.
 */
export type OrderStepKey =
  | "record_measure" | "build_quote" | "send_quote" | "new_quote_version" | "quote_waiting" | "remind_quote" | "request_prepay"
  | "mark_fabric_ordered" | "mark_fabric_arrived" | "to_sewing" | "mark_ready" | "arrange_delivery" | "collect_payment" | "close_order"
  | "ask_review" | "set_pickup" | "picked_up" | "reopen";

export type OrderStepInput = {
  kind: "sewing" | "cleaning";
  stage: "new" | "measure" | "quote" | "prepaid" | "pickup" | "in_work" | "ready" | "delivery" | "done" | "cancelled";
  /** Есть хотя бы одна позиция с шириной и высотой (если КП уже есть, замер считается сделанным). */
  measured: boolean;
  /** Действующее КП: принятое, иначе отправленное, иначе последнее. */
  quote: { status: "draft" | "sent" | "accepted" | "declined"; sentAt: Date | null; number?: string } | null;
  totalCents: number;
  paidCents: number;
  prepaidCents: number;
  fabricStatus: string | null;
  pickupAt?: Date | null;
  now: Date;
};

export type OrderStep = { key: OrderStepKey; situation: string; label: string; why: string };

export const QUOTE_REMIND_DAYS = 3;
const DAY = 86_400_000;
const eur = (c: number) => `${(c / 100).toLocaleString("ru-RU", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }).replace(/ /g, " ")} €`;

export function orderNextStep(i: OrderStepInput): OrderStep {
  const debt = i.totalCents - i.paidCents;
  const s = (key: OrderStepKey, situation: string, label: string, why: string): OrderStep => ({ key, situation, label, why });

  if (i.stage === "cancelled") return s("reopen", "Заказ отменён.", "Вернуть в работу", "Отменённый заказ не двигается дальше, пока его не вернут в работу.");
  if (i.stage === "done") {
    if (debt > 0) return s("collect_payment", `Заказ закрыт, но остался долг ${eur(debt)}.`, "Получить доплату", "Сумма заказа больше полученных платежей.");
    return s("ask_review", "Заказ закрыт и оплачен.", "Попросить отзыв", "Довольный клиент после закрытия — лучший момент попросить отзыв.");
  }
  if (i.stage === "delivery") {
    if (debt > 0) return s("collect_payment", `Доставка и монтаж: остался долг ${eur(debt)}.`, "Получить доплату", "Монтаж выполнен, а оплачено меньше суммы заказа.");
    return s("close_order", "Доставка и монтаж: заказ оплачен полностью.", "Закрыть заказ", "Долга нет — заказ можно закрыть.");
  }
  if (i.stage === "ready") return s("arrange_delivery", "Заказ готов.", "Согласовать доставку и монтаж", "Этап «Готово»: осталось договориться с клиентом о времени доставки.");
  if (i.stage === "in_work") return s("mark_ready", i.kind === "sewing" ? "Заказ в пошиве." : "Шторы в чистке.", "Отметить готовность", "Когда работа закончена, клиенту уйдёт сообщение о готовности.");

  if (i.kind === "cleaning") {
    if (i.stage === "pickup") return s("picked_up", "Ждём забора штор.", "Шторы забрали", "После забора заказ переходит в работу.");
    if (!i.pickupAt) return s("set_pickup", "Новый заказ на химчистку: время забора не назначено.", "Назначить забор", "Без времени забора выезд не попадёт в лист дня.");
    return s("picked_up", "Забор назначен.", "Шторы забрали", "После забора заказ переходит в работу.");
  }

  // Пошив до производства: замер → КП → предоплата → ткань → пошив.
  if (!i.measured && !i.quote) return s("record_measure", "Замера ещё нет.", "Записать замер", "Без размеров нельзя собрать КП.");
  const q = i.quote;
  if (!q) return s("build_quote", "Замер есть, КП ещё нет.", "Собрать КП", "КП собирается из позиций замера и каталога.");
  if (q.status === "draft") return s("send_quote", `КП${q.number ? ` №${q.number}` : ""} собрано, но не отправлено.`, "Отправить КП", "Клиент ещё не видел предложение.");
  if (q.status === "declined") return s("new_quote_version", "Клиент отклонил КП.", "Сделать новую версию КП", "Отправленную версию менять нельзя — нужна новая.");
  if (q.status === "sent") {
    const days = q.sentAt ? Math.floor((i.now.getTime() - q.sentAt.getTime()) / DAY) : 0;
    if (days >= QUOTE_REMIND_DAYS) return s("remind_quote", `КП отправлено ${days} дн. назад, ответа нет.`, "Напомнить про КП", `Без ответа ${QUOTE_REMIND_DAYS} дня и дольше — пора напомнить.`);
    return s("quote_waiting", "КП отправлено, ждём ответа клиента.", "Напомнить про КП", `Напоминание станет главным действием через ${QUOTE_REMIND_DAYS} дня без ответа.`);
  }
  // КП принято
  if (i.prepaidCents <= 0 && i.paidCents <= 0) return s("request_prepay", "КП принято, предоплаты нет.", "Запросить предоплату", "Работы начинаются после предоплаты.");
  const fabric = i.fabricStatus ?? "none";
  if (fabric === "none") return s("mark_fabric_ordered", "Предоплата получена, ткань не заказана.", "Отметить заказ ткани", "Ткань — самый долгий шаг, заказывайте сразу после предоплаты.");
  if (fabric === "ordered") return s("mark_fabric_arrived", "Ткань заказана, ждём поставку.", "Ткань пришла", "Когда ткань придёт, заказ можно передавать в пошив.");
  return s("to_sewing", "Ткань пришла.", "Передать в пошив", "Всё готово к раскрою и пошиву.");
}

/** Что блокирует заказ (красные строки на «Обзоре»). Пусто — ничего не мешает. */
export function orderBlockers(i: OrderStepInput & { dueAt?: Date | null; assigneeId?: string | null }): string[] {
  const out: string[] = [];
  if (i.stage === "cancelled" || i.stage === "done") return out;
  const sewing = i.kind === "sewing";
  const late = ["prepaid", "in_work", "ready", "delivery"].includes(i.stage);
  if (sewing && late && i.prepaidCents <= 0 && i.paidCents <= 0) out.push("Нет предоплаты");
  if (sewing && !i.measured && i.stage !== "new") out.push(i.quote ? "Размеры замера не внесены в заказ" : "Нет замера: размеры не записаны");
  if (sewing && i.stage === "in_work" && (i.fabricStatus ?? "none") !== "arrived" && i.fabricStatus !== "cut") out.push("Ткань ещё не пришла");
  if (i.quote?.status === "declined") out.push("Клиент отклонил КП");
  if (i.dueAt && i.dueAt < i.now && !["delivery"].includes(i.stage)) out.push("Срок готовности прошёл");
  if (i.assigneeId === null && i.stage !== "new") out.push("Не назначен ответственный");
  return out;
}
