/** Strings of /book (ru; lv/en fall back to ru until translated). Version of the consent text goes to the journal. */
export const BOOK_TEXT_VERSION = "book:v1-draft";
export const BOOK_TEXT = {
  title: "Заявка на запись",
  lead: "Выберите услугу и удобное время. Администратор подтвердит запись и напишет вам. Заявка не занимает время, пока мы не ответили.",
  service: "Услуга", choose: "Выберите", unsure: "Не знаю, подскажите",
  date: "Желаемая дата", part: "Время суток", guests: "Сколько гостей",
  name: "Ваше имя", phone: "Телефон", email: "E-mail", contactHint: "Нужен телефон или e-mail: так мы с вами свяжемся.",
  note: "Пожелания (по желанию)",
  consent: "Согласен(на) на обработку моих персональных данных (имя, телефон, e-mail) для ответа на заявку и записи на процедуры.",
  submit: "Отправить заявку",
  sentTitle: "Заявка принята", sentText: "Администратор свяжется с вами, подтвердит время и запишет вас.",
  selfService: "Хотите выбрать время сами?", selfServiceLink: "Онлайн-запись",
  needContact: "Укажите телефон или e-mail.",
} as const;
export const BOOK_PARTS = [
  { key: "any", label: "Любое" }, { key: "morning", label: "Утро (до 12)" }, { key: "day", label: "День (12–17)" }, { key: "evening", label: "Вечер (после 17)" },
] as const;
