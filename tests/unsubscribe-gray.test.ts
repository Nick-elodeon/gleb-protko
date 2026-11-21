/**
 * Граница «серого» класса (`classifyUnsubscribe`): правила не уверены → модель (HomeStory) или человек. Ясное «да» и ясное «нет» — без модели.
 */
import { describe, expect, it } from "vitest";
import { classifyUnsubscribe } from "@/lib/consent/unsubscribe-intent";

const K = (t: string) => classifyUnsubscribe(t).kind;

const GRAY: Record<"ru" | "lv" | "en", string[]> = {
  ru: ["Хватит", "Спасибо, не надо", "Не надо мне ваших акций", "Не пишите про акции", "Спам", "Надоели уже", "Неинтересно", "Достаточно, спасибо"],
  lv: ["Pietiek", "Paldies, nevajag", "Nerakstiet man vairs tādas lietas", "Beidziet", "Neinteresē"],
  en: ["Not interested", "No thanks", "Enough", "I don't need these messages", "Stop, wait, I meant Tuesday"],
};
const YES = ["Не пишите мне больше", "Отпишите меня", "Nerakstiet vairs", "Atsakos no reklāmas", "Unsubscribe", "No more texts please", "STOP"];
const NO = ["Хочу заказать шторы", "Можно завтра в 10?", "Напишите мне цену", "Отпишите цену", "Не пишите сюда, пишите в вотсап", "Не шлите пока счёт, муж посмотрит",
  "Не беспокойтесь, всё хорошо", "Отмените запись на пятницу", "Vēlos atteikties no pasūtījuma", "Atsakos no šī laika, varam citu?", "Lūdzu, nesūtiet rēķinu vēl",
  "Don't send the courier tomorrow", "hi, can you stop sending me the wrong size?", "Please don't call me, email me instead", "Don't text me after 10pm"];

describe("серый класс отписки", () => {
  for (const lang of ["ru", "lv", "en"] as const) {
    it(`${lang}: «хватит / не надо / stop», отрицание + «сообщения», неясное дополнение — серое`, () => { for (const t of GRAY[lang]) expect(K(t), t).toBe("gray"); });
  }
  it("ясное «да» — не серое (модель не нужна)", () => { for (const t of YES) expect(K(t), t).toBe("yes"); });
  it("ясное «нет»: обычный текст, другой канал или время, объект — заказ, визит, счёт, курьер", () => { for (const t of NO) expect(K(t), t).toBe("no"); });
  it("язык серого определяется", () => {
    expect(classifyUnsubscribe("Хватит").lang).toBe("ru");
    expect(classifyUnsubscribe("Pietiek").lang).toBe("lv");
    expect(classifyUnsubscribe("Not interested").lang).toBe("en");
  });
});
