/**
 * Тексты карточки «Опубликовать ролик?» и ответы автомонтажа. Одно место для карточки (`approvals/describe.ts`), Telegram и тестов.
 * Строки интерфейса идут из словаря `media.video.*` (RU и LV); промпты для ИИ остаются русским кодом: их люди не читают.
 */
import { t, tr, type Locale } from "@/i18n";

/** Значение `posts.origin` у роликов из бота (у фото — «photo»). */
export const VIDEO_ORIGIN = "video";
/** Версий монтажа по комментариям, не больше (как у карточек с текстом). */
export const MONTAGE_MAX_VERSION = 5;

export type HowMade = "ai" | "rules" | "people" | "nokey";

/** Честная метка Instagram этого бизнеса: «Опубликуется в @…» или «Опубликуете сами». */
export function igLabel(ig: { connected: boolean; handle: string | null }, locale?: Locale): string {
  const f = (k: string, p?: Record<string, string>) => (locale ? tr(locale, k, p) : t(k, p));
  return ig.connected ? (ig.handle ? f("media.video.igOnAs", { handle: ig.handle }) : f("media.video.igOn")) : f("media.video.igOff");
}

export function howText(how: HowMade, locale?: Locale): string {
  const k = { ai: "media.video.howAi", rules: "media.video.howRules", people: "media.video.howPeople", nokey: "media.video.howNoKey" }[how];
  return locale ? tr(locale, k) : t(k);
}

export function cardTexts(o: { name: string; manual: boolean; ig: { connected: boolean; handle: string | null }; how: HowMade; seconds: number }): { title: string; summary: string; ig: string } {
  const ig = igLabel(o.ig);
  return {
    title: t(o.manual ? "media.video.cardTitleManual" : "media.video.cardTitle", { name: o.name }),
    summary: t("media.video.cardSummary", { ig, how: howText(o.how), seconds: Math.max(1, Math.round(o.seconds)) }),
    ig,
  };
}

/** Задача для ИИ-монтажёра (код, не интерфейс). Правка владельца идёт как данные: правила в `owner_rules` и `ownerCorrections` важнее. */
export const MONTAGE_GOAL = "Собрать короткий вертикальный ролик Reels из этого видео: оставить самое сильное, убрать паузы и оговорки. Без титров, плашек, наездов и музыки: только куски, кадрирование 9:16 и концовка бренда.";
export const montageGoal = (fix?: string | null) => (fix?.trim() ? `${MONTAGE_GOAL}\nПравка владельца к прошлому монтажу: ${fix.trim().slice(0, 600)}` : MONTAGE_GOAL);
