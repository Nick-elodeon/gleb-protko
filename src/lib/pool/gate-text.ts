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
  on_hold: "Материал на удержании или в корзине.",
  sensitive: "В подписи или заметке данные о здоровье: нужна ручная проверка.",
  rights: "Права на материал не подтверждены (пересланное или неизвестный источник): подтвердите права.",
  rights_paid: "Для рекламы нужны свои материалы, фото из стока с лицензией или с разрешением клиента.",
  minors_ads: "Возможно, на фото ребёнок: реклама и ИИ запрещены.",
  minors_no_guardian: "Возможно, на фото ребёнок: публикация только с письменным согласием родителя.",
  people_unknown: "Не отмечено, есть ли на фото люди: отметьте «без людей» или «есть люди».",
  people_no_consent: "На фото люди, а съёмка не отмечена как «люди согласны».",
  people_no_personal_consent: "Для рекламы нужно согласие каждого человека в кадре (персональная ссылка). Быстрой отметки съёмки для рекламы недостаточно.",
  people_missing_persons: "Не все приглашённые дали согласие на рекламу.",
  source_deleted: "Файл удалён у источника, копии нет.",
};
