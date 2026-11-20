/**
 * Какие карточки ИИ переделывает по комментарию («версия 2») и почему не остальные.
 * Каждый вид: обработчик (`RevisionHandler`) или честная причина отказа, написанная для владельца. Тихого «не умею» нет:
 * причина показывается в тосте, когда комментарий закрывает карточку как «Нет · нужна правка».
 */
import type { Approval } from "@/lib/db/schema";
import { t as tl } from "@/i18n";
import { textHandler, textKind } from "./text";
import { quoteHandler } from "./quote";
import { planHandler } from "./plan";
import { taskHandler } from "./task";
import type { RevisionHandler } from "./types";

export type Reviewable = Pick<Approval, "kind" | "business"> & { payload?: Approval["payload"] };

const HANDLERS: RevisionHandler[] = [textHandler, quoteHandler, planHandler, taskHandler];

/** Обработчик вида; для рекламы и сообщений — только если действительно есть что переписывать (текст, шаблон, «Сделайте сами»). */
export function handlerFor(a: Reviewable): RevisionHandler | null {
  const h = HANDLERS.find((x) => x.kinds.includes(a.kind));
  if (!h) return null;
  if (h === textHandler && !textKind({ kind: a.kind, business: a.business, payload: a.payload ?? {} })) return null;
  return h;
}

/** Можно ли переделать карточку (для ленты; точная проверка с причиной — `handler.refusal`). */
export const canRevise = (a: Reviewable): boolean => handlerFor(a) !== null;

/** Почему эту карточку ИИ не переделывает (виды без обработчика). Пустая строка — переделывает. */
export function noReviseReason(a: Reviewable): string {
  if (handlerFor(a)) return "";
  switch (a.kind) {
    case "outbox.send": return tl("decisions.revise.refuseInvoice");
    case "expense": case "refund": return tl("decisions.revise.refuseMoneyDoc");
    case "month.close": return tl("decisions.revise.refuseMonthClose");
    case "message.send": return tl("decisions.revise.refusePolarReply");
    case "rule.level_change": case "data.delete": case "data.retention": case "content.connect": return tl("decisions.revise.refuseRights");
    case "content.lesson": case "ai.lesson": case "lab.hypotheses": case "lab.launch": case "lab.report": case "lab.decision": case "ads.hypothesis": return tl("decisions.revise.refuseLab");
    default: return /^ads\./.test(a.kind) ? tl("decisions.revise.refuseAdsAction") : tl("decisions.revise.refuseDefault");
  }
}
