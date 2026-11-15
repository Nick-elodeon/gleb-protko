/**
 * Каталог процессов Автопилота (SPEC §6): слова для экрана. Ключи те же, что у правил движка 2A (`defineRule`).
 * Здесь только то, что видит человек: название, группа, «когда», «что делает», потолок и что требуется.
 * Реестр в интерфейсе показывает процессы текущей и прошлых волн (D-36): `wave <= 4`.
 * Клиентский модуль (без базы).
 */
import type { Level } from "./levels";

export type ProcessGroup = "Связь с клиентом" | "Polar" | "HomeStory" | "Деньги" | "Команда" | "Сводки";
export const PROCESS_GROUPS: ProcessGroup[] = ["Связь с клиентом", "Polar", "HomeStory", "Деньги", "Команда", "Сводки"];

export type ProcessMeta = {
  key: string;
  title: string;
  group: ProcessGroup;
  business: "polar" | "homestory" | null;
  when: string;
  /** Шаги словами. */
  steps: string[];
  /** Одна фраза «что делает» для строки «Что будет». */
  does: string;
  defaultLevel: Level;
  maxLevel: Level;
  /** Почему выше потолка закрыто (если потолок < 4). */
  ceilingWhy?: string;
  /** Шаг «отправить клиенту» — зависит от канала. */
  sends?: { channel: "whatsapp" | "email" };
  needsAi?: boolean;
  /** Ключи в старых источниках (settings.rules / automations) для адаптера, пока таблицы 2A нет. */
  legacy?: string;
  wave: number;
  /** Куда вести «Править тексты»: `rule` — settings.rules, `automation` — automations.key. */
  texts?: { source: "rule" | "automation"; key: string };
};

const L = (k: ProcessMeta["key"], title: string, group: ProcessGroup, business: ProcessMeta["business"], when: string, does: string, defaultLevel: Level, maxLevel: Level, extra: Partial<ProcessMeta> = {}): ProcessMeta =>
  ({ key: k, title, group, business, when, does, steps: [does], defaultLevel, maxLevel, wave: 2, ...extra });

export const CATALOG: ProcessMeta[] = [
  L("crm.new_lead", "Первый ответ на заявку", "Связь с клиентом", null, "первое сообщение нового клиента", "ставит задачу «Ответить» через 15 минут (закрывается ответом или записью)", 1, 4, { legacy: "new_lead", texts: { source: "rule", key: "new_lead" } }),
  L("crm.sla_escalation", "Напомнить, что клиент ждёт", "Связь с клиентом", null, "клиент ждёт ответа дольше срока", "уведомляет ответственного, а при двойном сроке — владельца", 4, 4),
  L("crm.deal_stale", "Сделка без движения", "Связь с клиентом", null, "сделка без движения несколько дней", "ставит задачу ответственному «Следующий шаг»", 1, 4),
  L("crm.close_by_ref", "Закрыть лишние задачи", "Связь с клиентом", null, "клиент записан, оплатил или ответили", "закрывает связанные автозадачи", 4, 4, { legacy: "close_by_ref" }),
  L("hs.measure_reminder", "Напоминание о замере", "HomeStory", "homestory", "заказ переведён на «Замер»", "ставит задачу замерщику и напоминает клиенту за 24 ч", 1, 4, { legacy: "measure_reminder", sends: { channel: "whatsapp" }, texts: { source: "rule", key: "measure_reminder" } }),
  L("hs.measure_task", "Задача на замер", "HomeStory", "homestory", "заказ переведён на «Замер»", "создаёт задачу замерщику из шаблона с чек-листом", 4, 4),
  L("hs.stage_message", "Сообщение о новом этапе заказа", "HomeStory", "homestory", "заказ меняет этап", "пишет клиенту по шаблону этапа", 2, 4, { sends: { channel: "whatsapp" } }),
  L("hs.quote_followup", "Напомнить про КП", "HomeStory", "homestory", "КП отправлено, ответа нет 3 дня", "готовит напоминание клиенту", 3, 4, { legacy: "quote_followup", sends: { channel: "whatsapp" }, texts: { source: "rule", key: "quote_followup" } }),
  L("hs.clean_again", "«Пора почистить шторы»", "HomeStory", "homestory", "почти год после химчистки", "готовит приглашение со скидкой постоянным клиентам", 3, 3, { legacy: "clean_again", sends: { channel: "whatsapp" }, ceilingWhy: "Рекламные сообщения уходят только после вашего «Отправить».", texts: { source: "automation", key: "clean_again" } }),
  L("hs.lead_reply", "Автоответ на заявку HomeStory", "HomeStory", "homestory", "первое сообщение в HomeStory", "отвечает по шаблону: часы работы и что спросим", 0, 4, { legacy: "lead_reply", sends: { channel: "whatsapp" }, texts: { source: "automation", key: "lead_reply" } }),
  L("polar.booking_confirm", "Подтверждение записи", "Polar", "polar", "запись создана вручную", "готовит подтверждение: адрес и что взять с собой", 3, 4, { legacy: "booking_confirm", sends: { channel: "whatsapp" } }),
  L("polar.reminder_24h", "Напоминание о визите", "Polar", "polar", "за 24 ч до записи", "напоминает клиенту о визите на его языке", 3, 4, { legacy: "reminder_24h", sends: { channel: "whatsapp" }, texts: { source: "automation", key: "reminder_24h" } }),
  L("polar.after_visit", "Как самочувствие после визита", "Polar", "polar", "через 3 часа после визита", "спрашивает, как самочувствие, и предлагает следующую запись", 3, 4, { legacy: "after_visit", sends: { channel: "whatsapp" }, texts: { source: "automation", key: "after_visit" } }),
  L("polar.no_show", "Неявка: написать клиенту", "Polar", "polar", "через 30 минут после «не пришёл»", "готовит мягкое сообщение; при второй неявке — задача владельцу про предоплату", 3, 4, { legacy: "no_show", sends: { channel: "whatsapp" }, texts: { source: "rule", key: "no_show" } }),
  L("polar.winback", "Вернуть давно не бывавших", "Polar", "polar", "30 дней без визита", "готовит приглашение вернуться без скидки", 3, 3, { legacy: "winback_30", sends: { channel: "whatsapp" }, ceilingWhy: "Рекламные сообщения уходят только после вашего «Отправить».", texts: { source: "automation", key: "winback_30" } }),
  L("polar.pass_expiring", "Абонемент на грани", "Polar", "polar", "остался 1 сеанс или 14 дней", "готовит предложение продлить", 3, 4, { sends: { channel: "whatsapp" } }),
  L("polar.shift_open_task", "Открытие смены", "Polar", "polar", "начало смены по графику", "ставит администратору задачу «Открытие смены»", 4, 4),
  L("money.debt_reminder", "Напоминание о долге", "Деньги", "homestory", "кнопка или долг +3 дня", "готовит напоминание об остатке на языке клиента", 3, 3, { legacy: "debt", sends: { channel: "whatsapp" }, ceilingWhy: "Деньги клиента: сообщения о долге не уходят без вашего «Отправить».", texts: { source: "rule", key: "debt" } }),
  L("team.task_due_reminder", "Срок задачи близко", "Команда", null, "до срока задачи остаётся мало времени", "напоминает исполнителю", 4, 4),
  L("team.task_overdue", "Задача просрочена", "Команда", null, "срок задачи прошёл", "напоминает исполнителю, через сутки — владельцу", 4, 4),
  L("hs.day_route", "Лист выездов на день", "Команда", "homestory", "07:30 утром", "присылает исполнителю выезды дня в Telegram", 4, 4),
  L("staff.close_day", "Закрыть день", "Команда", null, "17:30 или по графику", "присылает сотруднику кнопку «Закрыть день»", 2, 2),
  L("owner.digest_daily", "Утренняя сводка", "Сводки", null, "08:00", "присылает владельцу факты дня: деньги, долги, что горит", 4, 4),
  L("owner.digest_evening", "Вечерняя сводка", "Сводки", null, "19:00", "присылает итог дня и кто не закрыл день", 4, 4),
  L("owner.digest_weekly", "Недельная сводка", "Сводки", null, "понедельник 09:00", "присылает отчёт недели: HomeStory, задачи, долги, команда", 4, 4),
  // ---- wave 3
  L("autopilot.level_suggestions", "Предложить повысить уровень процесса", "Сводки", null, "каждое утро", "если процесс месяц работает без правок, предлагает перевести его на уровень выше (вы решаете)", 3, 3, { wave: 3 }),
  L("metrics.nightly", "Ночной расчёт метрик", "Сводки", null, "каждую ночь после 02:00", "считает числа дня для целей и лаборатории; при первом запуске добирает 90 дней", 4, 4, { wave: 3 }),
  L("lab.measure", "Лаборатория: числа за вчера", "Сводки", null, "каждое утро после 06:00", "подтягивает вчерашние числа запущенных экспериментов; чего нет — ставит задачу «Внести числа»", 4, 4, { wave: 3 }),
  L("lab.report", "Лаборатория: срок теста вышел", "Сводки", null, "срок эксперимента закончился", "просит шаг «Итог» и готовит черновик отчёта; решение остаётся за вами", 4, 4, { wave: 3 }),
  // ---- wave 4 (4A «КП», 4B «Отзывы», 4C «Согласия и здоровье»)
  L("hs.quote_hot", "КП открыто 3 раза: позвонить клиенту", "HomeStory", "homestory", "клиент открыл ссылку на КП 3 раза за двое суток, а ответа нет", "ставит менеджеру задачу «Позвонить» и кладёт в описание заготовку разговора", 2, 2, { wave: 4, ceilingWhy: "Автоматических звонков нет: процесс только ставит задачу человеку." }),
  L("polar.waiver_request", "Анкета здоровья: отправить ссылку", "Polar", "polar", "запись впервые, анкеты нет или она устарела", "готовит сообщение со ссылкой на анкету; без согласия на сообщения уходит задачей администратору", 3, 4, { wave: 4, sends: { channel: "whatsapp" } }),
  L("polar.waiver_onsite", "Анкеты нет за 3 часа до визита", "Polar", "polar", "за 3 часа до записи анкета не заполнена", "ставит администратору задачу «Попросить заполнить на месте»", 4, 4, { wave: 4 }),
  L("polar.waiver_review", "Анкета: решить допуск", "Polar", "polar", "клиент подписал анкету с пунктами «нужно решить» или «нельзя»", "ставит владельцу задачу «Решить допуск» без деталей здоровья в тексте", 4, 4, { wave: 4 }),
  L("health.waiver_retention", "Анкеты: удалить ответы через 12 месяцев", "Команда", null, "прошёл год после последнего визита", "стирает ответы анкеты, оставляя только факт подписи", 4, 4, { wave: 4 }),
  L("polar.feedback", "Просьба оценить визит", "Polar", "polar", "через 3 часа после визита, не ночью", "делает ссылку на оценку и готовит просьбу клиенту; ссылку на Google получает любой, кто оценил", 3, 4, { wave: 4, sends: { channel: "whatsapp" } }),
  L("hs.feedback", "Просьба оценить заказ", "HomeStory", "homestory", "через 3 часа после выдачи заказа, не ночью", "делает ссылку на оценку и готовит просьбу клиенту; ссылку на Google получает любой, кто оценил", 3, 4, { wave: 4, sends: { channel: "whatsapp" } }),
  L("feedback.low_score", "Низкая оценка: позвонить клиенту", "Связь с клиентом", null, "клиент поставил 3 или ниже", "ставит ответственному задачу «Позвонить» с заготовкой разговора и сообщает владельцу", 4, 4, { wave: 4 }),
];

export const catalogByKey = (key: string): ProcessMeta | undefined => CATALOG.find((p) => p.key === key);
