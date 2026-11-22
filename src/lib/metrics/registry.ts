/**
 * Каталог метрик (SPEC §4.8). Клиентский модуль без базы: ключ, подпись, единица, направление «лучше», как складывать дни
 * (`agg`) и пороги лаборатории `min_n` / `min_days`. Формулы дня (`resolve`) живут в `resolve.ts` — их читает только
 * серверный код, и только через `metricPeriod()` (одна функция для «Сегодня», целей и baseline лаборатории).
 */
import type { Business } from "../db/schema";

export type MetricUnit = "count" | "eur" | "ratio" | "minutes";
/**
 * Как дни складываются в период:
 *  sum      — потоки (визиты, деньги): сумма дней;
 *  ratio    — доли и средние: сумма value·n / сумма n (n — знаменатель);
 *  snapshot — состояние «на сейчас» (долг, загрузка завтра): значение последнего дня; прошлое задним числом не восстановить,
 *             поэтому бэкфилл такие метрики пропускает.
 */
export type MetricAgg = "sum" | "ratio" | "snapshot";
export type MetricBusiness = Business | "all";

export type MetricDef = {
  key: string;
  label: string;
  unit: MetricUnit;
  /** up — чем больше, тем лучше; down — чем меньше, тем лучше. */
  direction: "up" | "down";
  business: MetricBusiness;
  agg: MetricAgg;
  /** Порог лаборатории: сколько наблюдений и дней нужно, чтобы вердикт был возможен (SPEC §4.7). */
  min_n: number;
  min_days: number;
  /** Строка-пояснение «как считаем» для экрана аналитики. */
  how: string;
};

const M = (key: string, label: string, unit: MetricUnit, direction: "up" | "down", business: MetricBusiness, agg: MetricAgg, min_n: number, min_days: number, how: string): MetricDef =>
  ({ key, label, unit, direction, business, agg, min_n, min_days, how });

export const METRICS: MetricDef[] = [
  M("polar.first_visits", "Первые визиты", "count", "up", "polar", "sum", 10, 14, "Состоявшиеся записи с отметкой «первый визит»."),
  M("polar.visits", "Визиты", "count", "up", "polar", "sum", 30, 14, "Состоявшиеся записи (пришли)."),
  M("polar.no_show_rate", "Доля неявок", "ratio", "down", "polar", "ratio", 30, 14, "Неявки / (пришли + неявки)."),
  M("polar.load_tomorrow", "Загрузка завтра", "count", "up", "polar", "snapshot", 0, 7, "Не отменённые записи на следующий день (на момент расчёта)."),
  M("polar.revenue", "Выручка Polar", "eur", "up", "polar", "sum", 0, 14, "Деньги по журналу платежей, как «Получено» на «Сегодня». Визиты Altegio без внесённой оплаты сюда не входят (та же сумма, что «Получено» на «Сегодня»)."),
  M("polar.pass_sales", "Продано абонементов", "count", "up", "polar", "sum", 5, 28, "Абонементы, созданные за день (без отменённых)."),
  M("polar.repeat_30d", "Повторные визиты за 30 дней", "ratio", "up", "polar", "ratio", 20, 28, "Доля пришедших, у кого за 30 дней до этого был визит."),
  M("hs.leads", "Заявки HomeStory", "count", "up", "homestory", "sum", 10, 14, "Новые сделки HomeStory."),
  M("hs.quotes_sent", "Отправлено КП", "count", "up", "homestory", "sum", 10, 14, "КП с отметкой отправки за день."),
  M("hs.quote_to_prepay", "КП → предоплата", "ratio", "up", "homestory", "ratio", 8, 28, "Заказы с первой оплатой / отправленные КП за тот же период (поток, не когорта)."),
  M("hs.paid_orders", "Заказы с оплатой", "count", "up", "homestory", "sum", 5, 14, "Заказы, по которым за день пришла первая оплата."),
  M("hs.quotes_unanswered", "КП без ответа", "count", "down", "homestory", "snapshot", 0, 7, "КП отправлены, клиент не принял и не отклонил (на момент расчёта)."),
  M("hs.revenue", "Выручка HomeStory", "eur", "up", "homestory", "sum", 0, 14, "Деньги по журналу платежей (та же сумма, что «Получено» на «Сегодня»)."),
  M("money.debt", "Долг клиентов", "eur", "down", "homestory", "snapshot", 0, 7, "Сумма остатков по заказам HomeStory (на момент расчёта)."),
  M("crm.first_reply_min", "Первый ответ, мин", "minutes", "down", "all", "ratio", 20, 14, "Среднее время от первого входящего до первого ответа в диалогах, начатых за день."),
  M("ig.saves", "Сохранения публикаций", "count", "up", "all", "sum", 20, 14, "Сохранения публикаций, вышедших за день (по данным Instagram на момент синхронизации)."),
  M("ig.profile_taps", "Переходы из профиля", "count", "up", "all", "sum", 30, 14, "Нажатия на ссылки профиля за день."),
  // ---- wave 5 «Контент» и «Реклама» (package F). Контент — без бизнеса (Instagram один), реклама — по бизнесам.
  M("ig.reach", "Охват публикаций", "count", "up", "all", "sum", 500, 7, "Охват публикаций, вышедших за день (по данным Instagram на момент синхронизации)."),
  M("ig.save_rate", "Сохранения на охват", "ratio", "up", "all", "ratio", 500, 7, "Сохранения / охват публикаций, вышедших за день."),
  M("ig.share_rate", "Репосты на охват", "ratio", "up", "all", "ratio", 500, 7, "Репосты / охват публикаций, вышедших за день."),
  M("ig.engagement_rate", "Вовлечённость на охват", "ratio", "up", "all", "ratio", 500, 7, "Лайки, комментарии, сохранения и репосты / охват публикаций, вышедших за день."),
  M("content.published", "Опубликовано постов", "count", "up", "all", "sum", 4, 14, "Посты и сторис со статусом «опубликован» за день."),
  M("content.first_pass_rate", "Одобрено с первого раза", "ratio", "up", "all", "ratio", 8, 28, "Одобренные за день посты без отклонений, перегенераций и правок до одобрения / все одобренные за день."),
  M("content.edits_per_post", "Правок на пост", "count", "down", "all", "ratio", 8, 28, "Перегенерации, правки и откаты версий до одобрения, в среднем на одобренный за день пост."),
  M("polar.ads_spend", "Реклама Polar: расход", "eur", "down", "polar", "sum", 0, 14, "Расход рекламы Polar за день (отчёт по объявлениям, иначе по кампаниям)."),
  M("hs.ads_spend", "Реклама HomeStory: расход", "eur", "down", "homestory", "sum", 0, 14, "Расход рекламы HomeStory за день (отчёт по объявлениям, иначе по кампаниям)."),
  M("polar.ads_leads", "Реклама Polar: заявки", "count", "up", "polar", "sum", 10, 14, "Заявки и переписки из рекламы Polar за день."),
  M("hs.ads_leads", "Реклама HomeStory: заявки", "count", "up", "homestory", "sum", 10, 14, "Заявки и переписки из рекламы HomeStory за день."),
  M("polar.ads_cpl", "Реклама Polar: цена заявки", "eur", "down", "polar", "ratio", 10, 14, "Расход / заявки рекламы Polar (взвешено по заявкам)."),
  M("hs.ads_cpl", "Реклама HomeStory: цена заявки", "eur", "down", "homestory", "ratio", 10, 14, "Расход / заявки рекламы HomeStory (взвешено по заявкам)."),
];

export const METRIC_KEYS = METRICS.map((m) => m.key);
const byKey = new Map(METRICS.map((m) => [m.key, m]));
export const metricDef = (key: string): MetricDef | undefined => byKey.get(key);
export function mustMetric(key: string): MetricDef {
  const m = byKey.get(key);
  if (!m) throw new Error(`Неизвестная метрика: ${key}`);
  return m;
}

/** Слова для значения: «12 900 €», «4 визита» без склонений, «35 %». */
export function formatMetric(def: Pick<MetricDef, "unit">, v: number | null): string {
  if (v === null || Number.isNaN(v)) return "—";
  const num = (x: number, d = 0) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: d }).format(x);
  if (def.unit === "eur") return `${num(v, Number.isInteger(v) ? 0 : 2)} €`;
  if (def.unit === "ratio") return `${num(v * 100, 1)} %`;
  if (def.unit === "minutes") return `${num(v)} мин`;
  return num(v);
}
