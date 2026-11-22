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
import { t } from "@/i18n";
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

  if (i.stage === "cancelled") return s("reopen", t("common.nextStep.zakazOtmenen"), t("common.common.vernutVRabotu"), t("common.nextStep.otmenennyyZakazNeDvigaetsya"));
  if (i.stage === "done") {
    if (debt > 0) return s("collect_payment", t("common.nextStep.zakazZakrytNoOstalsya", { debt: eur(debt) }), t("common.nextStep.poluchitDoplatu"), t("common.nextStep.summaZakazaBolshePoluchennyh"));
    return s("ask_review", t("common.nextStep.zakazZakrytIOplachen"), t("common.nextStep.poprositOtzyv"), t("common.nextStep.dovolnyyKlientPosleZakrytiya"));
  }
  if (i.stage === "delivery") {
    if (debt > 0) return s("collect_payment", t("common.nextStep.dostavkaIMontazhOstalsya", { debt: eur(debt) }), t("common.nextStep.poluchitDoplatu"), t("common.nextStep.montazhVypolnenAOplacheno"));
    return s("close_order", t("common.nextStep.dostavkaIMontazhZakaz"), t("common.nextStep.zakrytZakaz"), t("common.nextStep.dolgaNetZakazMozhno"));
  }
  if (i.stage === "ready") return s("arrange_delivery", t("common.nextStep.zakazGotov"), t("common.nextStep.soglasovatDostavkuIMontazh"), t("common.nextStep.etapGotovoOstalosDogovoritsya"));
  if (i.stage === "in_work") return s("mark_ready", i.kind === "sewing" ? t("common.nextStep.zakazVPoshive") : t("common.nextStep.shtoryVChistke"), t("common.nextStep.otmetitGotovnost"), t("common.nextStep.kogdaRabotaZakonchenaKlientu"));

  if (i.kind === "cleaning") {
    if (i.stage === "pickup") return s("picked_up", t("common.nextStep.zhdemZaboraShtor"), t("common.nextStep.shtoryZabrali"), t("common.nextStep.posleZaboraZakazPerehodit"));
    if (!i.pickupAt) return s("set_pickup", t("common.nextStep.novyyZakazNaHimchistku"), t("common.nextStep.naznachitZabor"), t("common.nextStep.bezVremeniZaboraVyezd"));
    return s("picked_up", t("common.nextStep.zaborNaznachen"), t("common.nextStep.shtoryZabrali"), t("common.nextStep.posleZaboraZakazPerehodit"));
  }

  // Пошив до производства: замер → КП → предоплата → ткань → пошив.
  if (!i.measured && !i.quote) return s("record_measure", t("common.nextStep.zameraEscheNet"), t("common.nextStep.zapisatZamer"), t("common.nextStep.bezRazmerovNelzyaSobrat"));
  const q = i.quote;
  if (!q) return s("build_quote", t("common.nextStep.zamerEstKpEsche"), t("common.nextStep.sobratKp"), t("common.nextStep.kpSobiraetsyaIzPoziciy"));
  if (q.status === "draft") return s("send_quote", t("common.nextStep.kpSobranoNoNe", { number: q.number ? ` №${q.number}` : "" }), t("common.nextStep.otpravitKp"), t("common.nextStep.klientEscheNeVidel"));
  if (q.status === "declined") return s("new_quote_version", t("common.nextStep.klientOtklonilKp"), t("common.nextStep.sdelatNovuyuVersiyuKp"), t("common.nextStep.otpravlennuyuVersiyuMenyatNelzya"));
  if (q.status === "sent") {
    const days = q.sentAt ? Math.floor((i.now.getTime() - q.sentAt.getTime()) / DAY) : 0;
    if (days >= QUOTE_REMIND_DAYS) return s("remind_quote", t("common.nextStep.kpOtpravlenoDnNazad", { days }), t("common.nextStep.napomnitProKp"), t("common.nextStep.bezOtvetaDnyaI", { quotereminddays: QUOTE_REMIND_DAYS }));
    return s("quote_waiting", t("common.nextStep.kpOtpravlenoZhdemOtveta"), t("common.nextStep.napomnitProKp"), t("common.nextStep.napominanieStanetGlavnymDeystviem", { quotereminddays: QUOTE_REMIND_DAYS }));
  }
  // КП принято
  if (i.prepaidCents <= 0 && i.paidCents <= 0) return s("request_prepay", t("common.nextStep.kpPrinyatoPredoplatyNet"), t("common.nextStep.zaprositPredoplatu"), t("common.nextStep.rabotyNachinayutsyaPoslePredoplaty"));
  const fabric = i.fabricStatus ?? "none";
  if (fabric === "none") return s("mark_fabric_ordered", t("common.nextStep.predoplataPoluchenaTkanNe"), t("common.nextStep.otmetitZakazTkani"), t("common.nextStep.tkanSamyyDolgiyShag"));
  if (fabric === "ordered") return s("mark_fabric_arrived", t("common.nextStep.tkanZakazanaZhdemPostavku"), t("common.nextStep.tkanPrishla"), t("common.nextStep.kogdaTkanPridetZakaz"));
  return s("to_sewing", t("common.nextStep.tkanPrishla2"), t("common.nextStep.peredatVPoshiv"), t("common.nextStep.vseGotovoKRaskroyu"));
}

/** Что блокирует заказ (красные строки на «Обзоре»). Пусто — ничего не мешает. */
export function orderBlockers(i: OrderStepInput & { dueAt?: Date | null; assigneeId?: string | null }): string[] {
  const out: string[] = [];
  if (i.stage === "cancelled" || i.stage === "done") return out;
  const sewing = i.kind === "sewing";
  const late = ["prepaid", "in_work", "ready", "delivery"].includes(i.stage);
  if (sewing && late && i.prepaidCents <= 0 && i.paidCents <= 0) out.push(t("common.nextStep.netPredoplaty"));
  if (sewing && !i.measured && i.stage !== "new") out.push(i.quote ? t("common.nextStep.razmeryZameraNeVneseny") : t("common.nextStep.netZameraRazmeryNe"));
  if (sewing && i.stage === "in_work" && (i.fabricStatus ?? "none") !== "arrived" && i.fabricStatus !== "cut") out.push(t("common.nextStep.tkanEscheNePrishla"));
  if (i.quote?.status === "declined") out.push(t("common.nextStep.klientOtklonilKp2"));
  if (i.dueAt && i.dueAt < i.now && !["delivery"].includes(i.stage)) out.push(t("common.nextStep.srokGotovnostiProshel"));
  if (i.assigneeId === null && i.stage !== "new") out.push(t("common.nextStep.neNaznachenOtvetstvennyy"));
  return out;
}

/** Действующее КП заказа: принятое, иначе отправленное, иначе последнее (`quotes` — новые первыми). */
export function liveQuoteOf<Q extends { status: string }>(quotes: Q[]): Q | null {
  return quotes.find((q) => q.status === "accepted") ?? quotes.find((q) => q.status === "sent") ?? quotes[0] ?? null;
}

/** Куда ведёт кнопка «Что дальше» заказа: вкладка замера, страница КП, оплата или обзор. */
export function orderStepHref(orderId: string, key: OrderStepKey): string {
  if (key === "record_measure") return `/orders/${orderId}?tab=measure`;
  if (["send_quote", "new_quote_version", "quote_waiting", "remind_quote"].includes(key)) return `/orders/${orderId}/quote`;
  if (key === "build_quote" || key === "request_prepay" || key === "collect_payment") return `/orders/${orderId}?tab=payment`;
  return `/orders/${orderId}`;
}

/**
 * Этап заказа отстаёт от фактов (КП отправлено, а заказ на «Новый»; КП принято и деньги получены, а заказ на «КП»):
 * какой этап предложить. Сам этап не меняется — его меняет человек (при смене можно написать клиенту). null — не отстаёт.
 */
export function orderStageBehind(i: OrderStepInput): OrderStepInput["stage"] | null {
  if (i.stage === "cancelled" || i.stage === "done") return null;
  if (i.kind === "cleaning") return i.stage === "new" && i.pickupAt ? "pickup" : null;
  if (!["new", "measure", "quote"].includes(i.stage)) return null;
  if (i.quote?.status === "accepted" && (i.paidCents > 0 || i.prepaidCents > 0)) return "prepaid";
  if ((i.quote?.status === "sent" || i.quote?.status === "accepted") && i.stage !== "quote") return "quote";
  return null;
}
