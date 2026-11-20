/** Допустимые размеры замера (SPEC §3.9): вне диапазона — подсветка и предупреждение, но не запрет. */
import type { OrderItem } from "@/lib/db/schema";
import { t } from "@/i18n";

export const WIDTH_CM = { min: 30, max: 800 } as const;
export const HEIGHT_CM = { min: 30, max: 400 } as const;

export const outOfRange = (v: number | undefined, r: { min: number; max: number }) => v !== undefined && v !== null && (v < r.min || v > r.max);

export function rangeIssues(it: Pick<OrderItem, "widthCm" | "heightCm">): string[] {
  const out: string[] = [];
  if (outOfRange(it.widthCm, WIDTH_CM)) out.push(t("orders.measureRules.shirinaSmVne", { widthCm: it.widthCm, min: WIDTH_CM.min, max: WIDTH_CM.max }));
  if (outOfRange(it.heightCm, HEIGHT_CM)) out.push(t("orders.measureRules.vysotaSmVne", { heightCm: it.heightCm, min: HEIGHT_CM.min, max: HEIGHT_CM.max }));
  return out;
}

/** Замер есть: хотя бы одна позиция с шириной и высотой. */
export const isMeasured = (items: OrderItem[]) => items.some((i) => !!i.widthCm && !!i.heightCm);
