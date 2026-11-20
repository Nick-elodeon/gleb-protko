/**
 * Human words for every approval kind (acceptance defect 2): no raw `task.stuck` anywhere on a card. Pure, no imports of the registry.
 * `label` = the topic chip; `yes` = the verb on the «Да» button when `verbsFor` has no special case; `effect` / `undo` = the «Что будет» lines.
 */
export type KindText = { label: string; yes: string; effect: string; undo: string };

export const KIND_TEXT: Record<string, KindText> = {
  "task.stuck": { label: "Застрявшая задача", yes: "Передать задачу дальше", effect: "Задача получит нового исполнителя или срок.", undo: "Исполнителя и срок можно поменять в задаче." },
  "task.assign": { label: "Задача команде", yes: "Поручить задачу", effect: "Задача появится у сотрудника.", undo: "Задачу можно переназначить или закрыть." },
  "idea.plan": { label: "Идея в план", yes: "Добавить идею в план", effect: "Идея попадёт в контент-план.", undo: "Из плана идею можно убрать." },
  "content.lesson": { label: "Урок дизайна", yes: "Включить урок", effect: "ИИ будет учитывать этот урок в новых постах.", undo: "Урок можно выключить в разделе «Контент»." },
  "ai.lesson": { label: "Урок для ИИ", yes: "Запомнить урок", effect: "ИИ будет учитывать этот урок.", undo: "Урок можно убрать в разделе «ИИ»." },
  "content.connect": { label: "Подключение аккаунта", yes: "Подключить аккаунт", effect: "Аккаунт соцсети подключится к панели.", undo: "Отключить можно в настройках." },
  "ads.hypothesis": { label: "Идея по рекламе", yes: "Передать в Лабораторию", effect: "Идея попадёт в Лабораторию на проверку.", undo: "Из Лаборатории идею можно убрать." },
  "lab.hypotheses": { label: "Гипотеза", yes: "Принять гипотезу", effect: "Гипотеза пойдёт в проверку.", undo: "Проверку можно остановить в Лаборатории." },
  "lab.launch": { label: "Запуск теста", yes: "Запустить тест", effect: "Тест начнётся и может потратить бюджет.", undo: "Тест можно остановить в Лаборатории." },
  "lab.report": { label: "Итог теста", yes: "Принять итог теста", effect: "Итог теста сохранится.", undo: "Итог можно пересмотреть в Лаборатории." },
  "ai.apply": { label: "Предложение ИИ", yes: "Применить предложение ИИ", effect: "Предложение будет применено.", undo: "Что можно отменить, написано в «Подробнее»." },
  "outbox.send": { label: "Сообщение клиенту", yes: "Отправить клиенту", effect: "Клиент получит сообщение.", undo: "Отправленное вернуть нельзя." },
  "discount": { label: "Скидка", yes: "Утвердить скидку", effect: "Скидка попадёт в КП.", undo: "Скидку можно убрать, пока КП не отправлено." },
  "expense": { label: "Расход", yes: "Утвердить расход", effect: "Расход попадёт в учёт.", undo: "Расход можно исправить в разделе «Деньги»." },
  "refund": { label: "Возврат", yes: "Одобрить возврат", effect: "Возврат будет записан.", undo: "Вернуть решение можно в разделе «Деньги»." },
  "data.retention": { label: "Сроки хранения данных", yes: "Удалить старые данные", effect: "Старые данные будут удалены.", undo: "Вернуть нельзя." },
  "ads.emergency_stop": { label: "Аварийный стоп рекламы", yes: "Снять стоп и возобновить", effect: "Реклама снова начнёт тратить бюджет.", undo: "Остановить можно снова в любой момент." },
  "ads.ip_exclude": { label: "Исключение адреса", yes: "Исключить адрес", effect: "Показ рекламы с этого адреса остановится.", undo: "Исключение можно снять в Ads Manager." },
  "ads.autopause_confirm": { label: "Реклама на паузе", yes: "Оставить на паузе", effect: "Объявление останется на паузе.", undo: "Включить можно в Ads Manager." },
};

const ADS_LABEL: Record<string, string> = { pause: "Пауза в рекламе", resume: "Включить рекламу", budget: "Бюджет рекламы", negative: "Минус-слово", keyword: "Пауза ключевого слова", revert: "Вернуть как было" };

/** Never returns the raw key: unknown `domain.action` becomes «Предложение». */
export function kindLabel(kind: string): string {
  if (KIND_TEXT[kind]) return KIND_TEXT[kind].label;
  const m = /^ads\.(\w+)$/.exec(kind);
  if (m && ADS_LABEL[m[1]]) return ADS_LABEL[m[1]];
  if (/^(ads|mkt)\./.test(kind)) return "Реклама";
  return "Предложение";
}

/** A title that looks like a key (`task.stuck`) or has no Cyrillic at all is replaced by the label of the kind. */
export function safeTitle(kind: string, title: string): string {
  const t = title.trim();
  if (!t || /(^|\s)[a-z]+\.[a-z_]+(\s|$)/i.test(t) || !/[А-Яа-яЁё]/.test(t)) return kindLabel(kind);
  return t;
}
