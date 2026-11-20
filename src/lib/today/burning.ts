/** Строка «Горит» (03-spec §4.2): только то, что действительно просрочено. Нечего показать — строки нет. */
import { plural } from "@/lib/activity/format";

export type BurnItem = { key: string; text: string; href: string };

export function burning(f: { overdueTasks: number; stuckOrders: number; lateReplies: number }): BurnItem[] {
  const out: BurnItem[] = [];
  if (f.overdueTasks > 0) out.push({ key: "tasks", text: `${f.overdueTasks} ${plural(f.overdueTasks, "задача команды просрочена", "задачи команды просрочены", "задач команды просрочены")}`, href: "/tasks?view=overdue" });
  if (f.stuckOrders > 0) out.push({ key: "orders", text: `${f.stuckOrders} ${plural(f.stuckOrders, "заказ стоит", "заказа стоят", "заказов стоят")} больше 7 дней`, href: "/orders" });
  if (f.lateReplies > 0) out.push({ key: "replies", text: `${f.lateReplies} ${plural(f.lateReplies, "клиент ждёт", "клиента ждут", "клиентов ждут")} ответа дольше 15 минут`, href: "/inbox" });
  return out;
}
