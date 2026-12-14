/**
 * The «⋯» of an idea — ONE list for the plan's idea window and the calendar's card / side panel (round 3 made the words the same,
 * round 4 (14.12) the items: the calendar showed 12, the plan 4). In this order:
 *
 *   Перенести · Повторить на другие дни… · Сделать как… (Reels · Карусель · Фото · Сторис · Threads) · Разобрать заново ·
 *   Заменить · Проверить идею · [Открыть в плане — only outside the plan] · ── · Убрать из плана
 *
 * «Убрать из плана» is last and apart (it never takes the focus first). Pure.
 */
import { t } from "@/i18n";

export type IdeaMenuKey = "move" | "repeat" | "make" | "analyse" | "threads" | "replace" | "lab" | "openPlan" | "drop";
export type IdeaMenuInput = {
  /** The idea has its analysis (three scores): «Разобрать заново», else «Разобрать идею». */
  analysed: boolean;
  /** The idea is meant for Threads too (its channels): «Сделать пост Threads» (only when «Сделать как…» is not offered — it holds Threads). */
  threads: boolean;
  /** A post is made / being made from it, or it is a Threads text: not replaced, not made again, not taken off the plan here. */
  used: boolean;
  /** Has a business (analysis, making a post, Threads need one). */
  business: boolean;
  /** Where the menu is: the plan's idea window has no «Открыть в плане». Default: the plan. */
  where?: "plan" | "calendar";
  /** The idea may be moved (writable, not made yet). */
  canMove?: boolean;
  /** The idea has a day to repeat from («Повторить на другие дни…»). */
  canRepeat?: boolean;
};

export function ideaMenuKeys(i: IdeaMenuInput): IdeaMenuKey[] {
  const out: IdeaMenuKey[] = [];
  const make = !i.used && i.business;
  if (i.canMove && !i.used) out.push("move");
  if (i.canRepeat) out.push("repeat");
  if (make) out.push("make");
  if (i.business) out.push("analyse");
  if (!make && i.threads && i.business) out.push("threads");
  if (!i.used) out.push("replace");
  out.push("lab");
  if (i.where === "calendar") out.push("openPlan");
  if (!i.used) out.push("drop");
  return out;
}

export function ideaMenuLabel(key: IdeaMenuKey, i: Pick<IdeaMenuInput, "analysed"> & { inLab?: boolean }): string {
  switch (key) {
    case "move": return t("content.cal.act.move");
    case "repeat": return t("series.copy.menu");
    case "make": return t("content.cal.act.makeAs");
    case "analyse": return i.analysed ? t("content.ieAnalyse.again") : t("content.ieAnalyse.button");
    case "threads": return t("content.threadsFromIdea.button");
    case "replace": return t("content.planBoard.zamenit");
    case "lab": return i.inLab ? t("content.planBoard.vChtoPoprobovat") : t("content.planBoard.proveritIdeyu");
    case "openPlan": return t("content.cal.act.openPlan");
    case "drop": return t("content.ideaMenu.drop");
  }
}
export const isDanger = (key: IdeaMenuKey) => key === "drop";

/** «Сделать как…»: the formats in the glossary order. */
export const IDEA_MAKE_FORMATS = ["reel", "carousel", "post", "story", "threads"] as const;
export type IdeaMakeFormat = (typeof IDEA_MAKE_FORMATS)[number];
/**
 * Round 6: «⋯ → Сделать как…» of an idea that already is a carousel offered «Карусель» again. The idea's own format is left out
 * (it is made by «Сделать пост»); «Фото» covers «photo» too. Pure, for the plan's idea window and the calendar's «⋯».
 */
export function makeFormatsFor<T extends string>(all: readonly T[], current?: string | null): T[] {
  const own = current === "photo" ? "post" : current;
  return all.filter((f) => f !== own);
}
export function ideaMakeLabel(f: IdeaMakeFormat): string {
  return f === "reel" ? t("content.cal.format.video") : f === "carousel" ? t("content.cal.format.carousel") : f === "post" ? t("content.cal.format.photo") : f === "story" ? t("content.cal.format.story") : t("content.cal.format.threads");
}
