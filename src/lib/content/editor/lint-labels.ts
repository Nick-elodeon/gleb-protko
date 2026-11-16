/** Russian names of slide-lint rules for the editor (client-safe copy: the server list in carousel/checks.ts pulls in the whole content-core). */
export const LINT_TEXT: Record<string, string> = {
  MIN_FONT: "Слишком мелкий шрифт", MIXED_SCRIPT: "В слове смешаны кириллица и латиница", TEXT_OVERFLOW: "Текст не помещается", TEXT_OVERLAP: "Тексты наезжают друг на друга",
  LOGO_OVERLAP: "Логотип перекрыт", SAFE_ZONE: "Текст у самого края", HEADLINE_LONG: "Длинный заголовок", BODY_LONG: "Много текста на слайде", HIERARCHY: "Заголовок почти не крупнее текста",
  NO_BRAND_COLOR: "Нет цветов бренда", PRODUCT_SLIDE_WITHOUT_PRODUCT: "Слайд про товар без фото товара", CTA_WITHOUT_ADDRESS: "Призыв без адреса или ссылки",
  COUNTER_SEQUENCE: "Сбита нумерация слайдов", ACCENT_INCONSISTENT: "Акцентные слова выглядят по-разному",
};
