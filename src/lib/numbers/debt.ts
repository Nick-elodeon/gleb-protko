/**
 * «Нам должны», definition v1: the balance of HomeStory ORDERS (`total − paid`, not cancelled): the same figure as `/finance` and the
 * «Сегодня» metric `money.debt`. The invoice-based figure of `/finance/report` (both businesses) is another entity; it is named differently there.
 * `owed()` that merges orders and invoices without double count comes in wave 2 (needs the production check of `scripts/prod-numbers.sql`).
 */
import type { Business } from "../db/schema";
import { receivables } from "../overview";
import { atDay, type Num } from "./types";

export type Owed = Num & { parts: Num[]; lateCents: number; orders: number };

export async function owedV1(biz: Business[], today: string): Promise<Owed> {
  const hs = biz.includes("homestory") ? await receivables() : { cents: 0, lateCents: 0, orders: 0 };
  const part: Num = { value: hs.cents, unit: "eur", period: atDay(today), source: "остаток по заказам HomeStory", scope: "homestory" };
  return {
    value: hs.cents, unit: "eur", period: atDay(today), source: "заказы HomeStory: остаток к оплате", scope: [...biz].sort().join("+") || "none",
    parts: [part], lateCents: hs.lateCents, orders: hs.orders,
    caveat: "Считаются заказы HomeStory, включая ещё не выставленные счётом. Счета Polar сюда не входят.",
  };
}
