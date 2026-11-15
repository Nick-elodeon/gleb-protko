/**
 * Этапы заказа для клиента (страница `/o/<token>`): внутренние этапы сворачиваются в 5–6 понятных шагов.
 * Чистая функция: тестируется без базы. Показываем только то, что клиенту можно знать: этап, даты замера/забора/срока/доставки.
 */
import type { Order } from "../db/schema";

export type TimelineStep = {
  key: string;
  label: string;
  state: "done" | "current" | "todo";
  /** Подпись даты и сама дата (ISO), если она известна. */
  when: { label: string; at: string } | null;
};
export type Timeline = { steps: TimelineStep[]; cancelled: boolean; finished: boolean; currentLabel: string };

type Src = Pick<Order, "kind" | "stage" | "createdAt" | "measureAt" | "pickupAt" | "dueAt" | "deliveryAt" | "completedAt">;
type Def = { key: string; label: string; stages: Order["stage"][] };

const SEWING: Def[] = [
  { key: "accepted", label: "Заказ принят", stages: ["new"] },
  { key: "measure", label: "Замер", stages: ["measure"] },
  { key: "offer", label: "Предложение и предоплата", stages: ["quote", "prepaid"] },
  { key: "work", label: "Пошив", stages: ["in_work"] },
  { key: "ready", label: "Готово", stages: ["ready"] },
  { key: "delivery", label: "Доставка и монтаж", stages: ["delivery"] },
];
const CLEANING: Def[] = [
  { key: "accepted", label: "Заказ принят", stages: ["new"] },
  { key: "pickup", label: "Забираем вещи", stages: ["pickup"] },
  { key: "work", label: "Чистка", stages: ["in_work"] },
  { key: "ready", label: "Готово", stages: ["ready"] },
  { key: "delivery", label: "Доставка", stages: ["delivery"] },
];

export function buildTimeline(o: Src): Timeline {
  const defs = o.kind === "sewing" ? SEWING : CLEANING;
  const cancelled = o.stage === "cancelled";
  const finished = o.stage === "done";
  const cur = cancelled ? -1 : finished ? defs.length : defs.findIndex((d) => d.stages.includes(o.stage));
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  const when = (key: string): TimelineStep["when"] => {
    const at = key === "accepted" ? iso(o.createdAt) : key === "measure" ? iso(o.measureAt) : key === "pickup" ? iso(o.pickupAt)
      : key === "work" ? iso(o.dueAt) : key === "delivery" ? iso(finished ? o.completedAt ?? o.deliveryAt : o.deliveryAt) : null;
    if (!at) return null;
    const label = key === "accepted" ? "Принят" : key === "measure" ? "Замер" : key === "pickup" ? "Заберём" : key === "work" ? "Ожидаем к" : finished ? "Выполнен" : "Доставка";
    return { label, at };
  };
  const steps: TimelineStep[] = defs.map((d, i) => ({
    key: d.key, label: d.label, when: when(d.key),
    state: cancelled ? "todo" : i < cur ? "done" : i === cur ? "current" : "todo",
  }));
  const currentLabel = cancelled ? "Заказ отменён" : finished ? "Заказ выполнен" : defs[cur]?.label ?? "В работе";
  return { steps, cancelled, finished, currentLabel };
}
