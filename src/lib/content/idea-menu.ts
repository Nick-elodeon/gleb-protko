/**
 * Round 3 (14.12): the «⋯» of an idea said different things in the plan's idea window and in the calendar's side panel («Убрать» there,
 * «Удалить» here; «Разобрать заново» a button in one, a menu item in the other). ONE list for both, in this order: neutral actions first,
 * «Убрать из плана» last and apart (it never takes the focus first). Pure.
 */
import { t } from "@/i18n";

export type IdeaMenuKey = "analyse" | "threads" | "replace" | "lab" | "drop";
export type IdeaMenuInput = {
  /** The idea has its analysis (three scores): «Разобрать заново», else «Разобрать идею». */
  analysed: boolean;
  /** The idea is meant for Threads too (its channels): «Сделать пост Threads». */
  threads: boolean;
  /** A post is made / being made from it, or it is a Threads text: not replaced, not taken off the plan here. */
  used: boolean;
  /** Has a business (analysis, Threads need one). */
  business: boolean;
};

export function ideaMenuKeys(i: IdeaMenuInput): IdeaMenuKey[] {
  const out: IdeaMenuKey[] = [];
  if (i.business) out.push("analyse");
  if (i.threads && i.business) out.push("threads");
  if (!i.used) out.push("replace");
  out.push("lab");
  if (!i.used) out.push("drop");
  return out;
}

export function ideaMenuLabel(key: IdeaMenuKey, i: Pick<IdeaMenuInput, "analysed"> & { inLab?: boolean }): string {
  switch (key) {
    case "analyse": return i.analysed ? t("content.ieAnalyse.again") : t("content.ieAnalyse.button");
    case "threads": return t("content.threadsFromIdea.button");
    case "replace": return t("content.planBoard.zamenit");
    case "lab": return i.inLab ? t("content.planBoard.vChtoPoprobovat") : t("content.planBoard.proveritIdeyu");
    case "drop": return t("content.ideaMenu.drop");
  }
}
export const isDanger = (key: IdeaMenuKey) => key === "drop";
