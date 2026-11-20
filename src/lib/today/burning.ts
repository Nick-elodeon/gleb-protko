/** Строка «Горит» (03-spec §4.2): только то, что действительно просрочено. Нечего показать — строки нет. */

import { t } from "@/i18n";

export type BurnItem = { key: string; text: string; href: string };

export function burning(f: { overdueTasks: number; stuckOrders: number; lateReplies: number }): BurnItem[] {
  const out: BurnItem[] = [];
  if (f.overdueTasks > 0) out.push({ key: "tasks", text: t("today.burning.zadachaKomandyProsrochena", { overdueTasks: f.overdueTasks }), href: "/tasks?view=overdue" });
  if (f.stuckOrders > 0) out.push({ key: "orders", text: t("today.burning.zakazStoitBolsheDney", { stuckOrders: f.stuckOrders }), href: "/orders" });
  if (f.lateReplies > 0) out.push({ key: "replies", text: t("today.burning.klientZhdetOtvetaDolshe", { lateReplies: f.lateReplies }), href: "/inbox" });
  return out;
}
