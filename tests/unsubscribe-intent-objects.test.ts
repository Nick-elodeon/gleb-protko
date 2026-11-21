/**
 * W3-fx п.3: ложная отписка. Отмена заказа или визита, «не шлите пока счёт», «stop sending me the wrong size», «звоните вечером»,
 * «удалите из группы», «пишите в вотсап» — НЕ отписка. Отписка — только если объект «сообщения / рассылка / реклама / zinas / reklāma /
 * abonēšana» или фраза без дополнения. Переход на другой канал ищется по всему хвосту. (Перенесено из audit/review_w3/unsub.)
 */
import { describe, expect, it } from "vitest";
import { detectUnsubscribe } from "@/lib/consent/unsubscribe-intent";

const V = (t: string) => detectUnsubscribe(t).verdict;

const YES: Record<"ru" | "lv" | "en", string[]> = {
  ru: ["Не пишите мне больше", "не пишите", "Не присылайте мне рекламу", "Не шлите мне ваши рассылки", "Перестаньте присылать сообщения", "Прекратите рассылку",
    "Отписка от рассылки", "отписка", "Отпишите меня", "Удалите меня из рассылки", "Уберите мой номер из вашей базы", "Удалите меня", "Больше не пишите и не звоните",
    "Хватит мне писать", "Не беспокойте меня больше"],
  lv: ["Nerakstiet vairs", "Nesūtiet man ziņas", "Lūdzu, nesūtiet man reklāmu", "Atsakos no reklāmas", "Gribu atteikties no jūsu ziņām", "Atceliet abonēšanu",
    "Vēlos atteikties no abonēšanas", "Atsakos", "Pārtrauciet sūtīt ziņas", "Izdzēsiet mani no saraksta", "Negribu vairs saņemt reklāmu", "Atrakstieties"],
  en: ["Stop messaging me", "Please stop sending me messages", "Don't text me again", "Do not email me", "Unsubscribe", "Remove me from your mailing list",
    "I don't want to receive your newsletter", "No more promotions", "Stop sending me ads", "Take me off your list"],
};
const NOT: Record<"ru" | "lv" | "en", string[]> = {
  ru: ["Отмените запись на пятницу", "Отмените, пожалуйста, мою запись", "Не пишите мне больше сюда, пишите в вотсап", "Не пишите сюда, пишите в вотсап",
    "Не шлите пока счёт, муж посмотрит", "Перестаньте звонить мне на работу, звоните вечером", "Удалите меня из группы в вотсапе, я уже записалась",
    "Не беспокойтесь, всё хорошо", "Не присылайте курьера завтра", "Уберите мой номер из заказа, вот новый", "Перестаньте писать в инстаграм, я там не бываю",
    "Не отправляйте пока ткань, я выбираю", "Отпишите цену"],
  lv: ["Vēlos atteikties no pasūtījuma", "Gribu atteikties no mērīšanas rīt", "Atsakos no šī laika, varam citu?", "Atceliet man vizīti rīt", "Atceliet vizīti, lūdzu",
    "Nesūtiet rēķinu vēl", "Nerakstiet man uz WhatsApp, rakstiet e-pastā", "Pārtrauciet zvanīt uz darbu, zvaniet vakarā", "Atteikties no piegādes"],
  en: ["Please don't send the invoice yet", "hi, can you stop sending me the wrong size?", "Don't send the courier tomorrow", "Stop, wait, I meant Tuesday",
    "Please don't call me, email me instead", "Don't text me after 10pm", "Stop calling me at work, call me in the evening", "Remove me from the waiting list for Friday? I found a slot"],
};

describe("отписка: объект и смена канала", () => {
  for (const lang of ["ru", "lv", "en"] as const) {
    it(`${lang}: отписка — сообщения/рассылка/реклама или без дополнения`, () => { for (const t of YES[lang]) expect(V(t), t).toBe("yes"); });
    it(`${lang}: отмена заказа/визита, счёт, размер, другой канал — не отписка (максимум «возможно»)`, () => { for (const t of NOT[lang]) expect(V(t), t).not.toBe("yes"); });
  }
  it("набор не меньше 30 примеров в каждую сторону", () => {
    expect(Object.values(YES).flat().length).toBeGreaterThanOrEqual(30);
    expect(Object.values(NOT).flat().length).toBeGreaterThanOrEqual(30);
  });
});
