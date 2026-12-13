/** Client-safe: gate codes and block texts (no DB / server imports). */
export type GateCode =
  | "on_hold" | "sensitive" | "rights" | "rights_paid" | "minors_ads" | "minors_no_guardian" | "people_unknown"
  | "people_no_consent" | "people_no_personal_consent" | "people_missing_persons" | "source_deleted";

/** Codes about people in the frame (checked / consented). */
export const PEOPLE_GATE_CODES: readonly GateCode[] = ["people_unknown", "people_no_consent", "people_no_personal_consent", "people_missing_persons"];

/**
 * May a material with this organic-gate result go over a montage as own b-roll? Owner 10.12: people in the frame are no reason to refuse an
 * insert (Polar and HomeStory); everything about the data (rights, hold, health data, minors, deleted at source) still is. Client-safe.
 */
export const montageInsertAllowed = (organic: GateCode | "ok"): boolean => organic === "ok" || PEOPLE_GATE_CODES.includes(organic);

export const BLOCK_TEXT: Record<GateCode, string> = {
  on_hold: "Этот файл отложен или в корзине. Верните его в «Фото и видео» или выберите другой.",
  sensitive: "В подписи или заметке к файлу есть данные о здоровье. Откройте файл в «Фото и видео» и проверьте подпись.",
  rights: "Неизвестно, можно ли использовать этот файл (его переслали или источник неизвестен). Подтвердите права в «Фото и видео».",
  rights_paid: "Для рекламы подходят только свои фото и видео, сток с лицензией или снимки с разрешением клиента. Выберите другой файл.",
  minors_ads: "Возможно, на фото ребёнок: в рекламу и обработку ИИ такое фото не идёт. Выберите другое фото.",
  minors_no_guardian: "Возможно, на фото ребёнок: выложить можно только с письменным согласием родителя. Отметьте согласие в «Фото и видео».",
  people_unknown: "Не отмечено, есть ли на фото люди. Отметьте «без людей» или «есть люди» в «Фото и видео».",
  people_no_consent: "На фото есть люди, а их согласие не отмечено. Отметьте у съёмки «люди согласны» в «Фото и видео».",
  people_no_personal_consent: "Для рекламы нужно согласие каждого человека на фото. Отправьте им личные ссылки из «Фото и видео».",
  people_missing_persons: "Не все люди на фото дали согласие на рекламу. Дождитесь согласия или выберите другое фото.",
  source_deleted: "Файл удалён там, откуда он пришёл, а копии нет. Загрузите его заново.",
};
