/**
 * Russian text of the idea engine UI (the panel speaks Russian; ported from Social Assist src/lib/idea-engine/copy.ts).
 * Never names the model vendor: it is «ИИ». Owner's words: «первая фраза» (not the jargon word), «предположение».
 */
import type { ScoreKey } from "./scores";

export const SCORE_NAME: Record<ScoreKey, string> = { trend: "Трендовость", viral: "Охват", sell: "Продающая сила" };
export const SCORE_SHORT: Record<ScoreKey, string> = { trend: "Тренд", viral: "Охват", sell: "Продажи" };
export const SCORE_HINT: Record<ScoreKey, string> = { trend: "Это сейчас в движении?", viral: "Поделятся, сохранят, ответят?", sell: "Приведёт к заявке или записи?" };
export const LEVEL_NAME = { weak: "слабая", medium: "средняя", strong: "сильная", top: "топ" } as const;
export const SOURCE_NAME = { data: "по данным", mixed: "данные и ИИ", ai: "оценка ИИ", rules: "оценка по правилам" } as const;
export const CONFIDENCE_NAME = { low: "низкая", medium: "средняя", high: "высокая" } as const;

export const IE_TEXT = {
  forecast: "Прогноз",
  confidence: "Уверенность",
  groupLabel: "Оценки идеи от 0 до 100",
  basisTitle: "Как посчитано",
  noData: "Данных по таким постам пока нет: это оценка ИИ по правилам платформ (не выше 70).",
  disclaimer: "Это прогноз. Реальный результат покажем после публикации.",
  judgeDown: "Проверяющий ИИ был недоступен: оценка посчитана только по правилам.",
  cappedCaption: "без данных · уточнится после публикаций",
  noTrends: "нет свежих трендов",
  analysisMore: "Подробный анализ",
  who: "Кому", why: "Зачем", how: "Как зацепит",
  noInfo: "нет данных",
  planLeader: "Лучшая идея недели",
  lineageRework: "Новая версия лучшей идеи",
  lineageSimilar: "Похожая на лучшую идею",
  channels: "Каналы",
} as const;

export const FIELD_NAME = {
  segment: "Сегмент", buyingPower: "Платёжеспособность", motive: "Мотив", jtbd: "Задача клиента", awareness: "Осведомлённость",
  triggers: "Поводы поделиться", hookType: "Тип первой фразы", cta: "Призыв", proof: "Чем подтверждаем", whyItWorks: "Почему сработает",
  risks: "Риски", topic: "Тема", priceSensitivity: "чувствительность к цене",
} as const;

/** «?» lines: what each part of a score is. {n} — rubric 1–5 or a count, {detail} — a name. */
export const PART_TEXT: Record<string, string> = {
  trend_card: "Тренд: {detail}",
  season_ai: "Сезон и повод, оценка ИИ: {n} из 5",
  season_rules: "Сезон по теме (правило)",
  triggers: "Поводы поделиться: {n} из 3",
  hook_ai: "Сила первой фразы, оценка ИИ: {n} из 5",
  hook_rules: "Первая фраза по признакам (правило)",
  share_ai: "Повод переслать, оценка ИИ: {n} из 5",
  stage: "Осведомлённость: {detail}",
  offer_ai: "Конкретика и доказательство, оценка ИИ: {n} из 5",
  offer_rules: "Какое доказательство в посте (правило)",
  friction_ai: "Простота одного шага, оценка ИИ: {n} из 5",
  friction_rules: "Один призыв и простота шага (правило)",
  power: "Платёжеспособность: {detail}",
  own_posts: "Ваши посты «{detail}»: {n}, в среднем ×{lift} к норме",
};

export const ENUM_LABEL = {
  motive: { save_money: "сэкономить", save_time: "сэкономить время", avoid_mistake: "не ошибиться", status_taste: "вкус и статус", comfort_safety: "комфорт и безопасность", belonging: "быть «своим»", curiosity: "любопытство", fix_pain: "решить проблему" },
  awareness: { unaware: "не знает о проблеме", problem: "знает проблему", solution: "ищет решение", product: "сравнивает варианты", most: "готов заказать" },
  trigger: { social_currency: "есть чем гордиться", trigger: "напоминает о себе", emotion: "эмоция", public: "видно другим", practical: "польза", story: "история" },
  hook: { choice_ab: "«А или Б»", mistake_n1: "ошибка №1", unpopular_opinion: "непопулярное мнение", myth_vs_truth: "миф и правда", number_surprise: "неожиданная цифра", mini_story: "мини-история", how_to_fast: "как быстро", before_after: "до и после", question_pain: "вопрос о проблеме", behind_scenes: "за кадром", checklist: "чек-лист", comparison_price: "сравнение цены" },
  cta: { reply: "ответить", save: "сохранить", send: "переслать другу", visit: "зайти на сайт", dm: "написать в личные", ask_price: "спросить цену", none: "без призыва" },
  power: { budget: "бюджетный", mid: "средний", premium: "премиум", mixed: "смешанный", unknown: "цены не заданы" },
  sensitivity: { low: "низкая", mid: "средняя", high: "высокая" },
  risk: { claims_unverified: "утверждение без подтверждения", price_unknown: "цена не подтверждена", competitor_mention: "упоминание конкурента", regulated: "чувствительная тема", repeats_recent: "повторяет недавнее", needs_real_photo: "нужно реальное фото", low_fit_with_brand_voice: "не в голосе бренда" },
  proof: { real_photo: "реальное фото", catalog_price: "цена из прайса", customer_question: "вопрос клиента", how_to_step: "шаг инструкции", own_experience: "опыт мастера", none: "без доказательства" },
  network: { instagram: "Instagram", facebook: "Facebook", threads: "Threads" },
  format: { carousel: "карусель", reel: "Reels", photo: "фото", story: "сторис", post: "пост", feed: "лента" },
  kind: { question: "вопрос-выбор", tip: "совет", opinion: "мнение", poll: "опрос", story: "история", photo: "фото + текст", light: "лёгкий пост" },
  mix: { pattern: "уже сработало у нас", base: "обычная тема", experiment: "новое, пробуем" },
} as const;

export type EnumGroup = keyof typeof ENUM_LABEL;
export function enumLabel(group: EnumGroup, value: string | null | undefined): string {
  if (!value) return "";
  return (ENUM_LABEL[group] as Record<string, string>)[value] ?? value;
}
export const fill = (template: string, vars: Record<string, string | number>) => Object.entries(vars).reduce((out, [k, v]) => out.replaceAll(`{${k}}`, String(v)), template);

/** «Основа: 2 тренда · 12 своих постов» */
export function basisSummary(trends: number, nOwn: number): string {
  const parts: string[] = [];
  parts.push(trends ? `${trends} ${plural(trends, "тренд", "тренда", "трендов")}` : "без трендов");
  parts.push(nOwn ? `${nOwn} ${plural(nOwn, "свой пост", "своих поста", "своих постов")}` : "своих постов пока нет");
  return `Основа: ${parts.join(" · ")}`;
}
export function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
}
