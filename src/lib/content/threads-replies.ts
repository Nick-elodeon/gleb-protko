/**
 * «Задания на ответы» (playbook §5 and rule 9): replies matter more than posts, but nothing is sent automatically —
 * these are tasks for a person. Pure text per business and day.
 */
import type { Business } from "@/lib/db/schema";

export type ReplyTask = { time: string; title: string; hint: string };

const TARGETS: Record<Business, string> = {
  homestory: "местные дизайнеры интерьера, ремонтные и домашние темы, магазины тканей и мебели в Риге",
  polar: "местные темы про баню, парную, зиму и отдых в Латвии, соседние клубы и кафе в Пиньки и Юрмале",
};

/** Two blocks a day: after the morning post and in the evening. Sunday has no posts, so only comment answers. */
export function threadsReplyTasks(business: Business, day: number): ReplyTask[] {
  const sunday = day === 6;
  return [
    { time: "09:15", title: sunday ? "Ответить на комментарии за неделю" : "Ответить на комментарии под своими постами", hint: "Ответ в течение 2 рабочих часов. Это главный сигнал для ленты: отвечайте по существу, не шаблоном." },
    { time: "10:00", title: "5 ответов под чужими постами", hint: `Где искать: ${TARGETS[business]}. Короткая реплика по делу, без рекламы и ссылок.` },
    { time: "18:00", title: "Ответы на комментарии и ещё 5 реплик", hint: "Вечером постов нет, только разговор: ответьте на новые комментарии и оставьте пять реплик под чужими постами." },
  ];
}
