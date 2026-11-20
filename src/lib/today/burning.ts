/** Строка «Горит» (03-spec §4.2): только то, что действительно просрочено. Нечего показать — строки нет. */
import { plural } from "@/lib/activity/format";

export type BurnItem = { key: string; text: string; href: string };

export function burning(f: { overdueTasks: number; stuckOrders: number; lateReplies: number }): BurnItem[] {
  const out: BurnItem[] = [];
  if (f.overdueTasks > 0) out.push({ key: "tasks", text: `просрочено у команды ${f.overdueTasks}`, href: "/tasks?view=overdue" });
  if (f.stuckOrders > 0) out.push({ key: "orders", text: `${f.stuckOrders} ${plural(f.stuckOrders, "заказ стоит", "заказа стоят", "заказов стоят")} больше 7 дней`, href: "/orders" });
  if (f.lateReplies > 0) out.push({ key: "replies", text: `без ответа дольше 15 минут: ${f.lateReplies}`, href: "/inbox" });
  return out;
}
