/**
 * Чистые функции КП: подсказка метража ткани, разбор введённых чисел, заготовка строк из замера.
 * Без БД и без React: безопасны для сервера и клиента, покрыты tests/homestory.test.ts.
 */
import type { OrderItem, QuoteLine } from "./db/schema";
import { parseMoney } from "./money";

export type CalcSettings = { foldFactor: number; reservePercent: number; roundStep: number };

/**
 * Метраж ткани для шторы: ширина карниза (см) × складка × (1 + запас %), в метрах, округление ВВЕРХ до шага (0,5 м).
 * Это подсказка: строка КП остаётся редактируемой.
 */
export function fabricMeters(widthCm: number, calc: CalcSettings): number {
  if (!Number.isFinite(widthCm) || widthCm <= 0) return 0;
  const step = calc.roundStep > 0 ? calc.roundStep : 0.5;
  const raw = (widthCm / 100) * calc.foldFactor * (1 + calc.reservePercent / 100);
  // 1e-9: 2.5000000000000004 не должно уходить на следующий шаг из-за float
  return Math.ceil(raw / step - 1e-9) * step;
}

/** Число из поля ввода: «1 240,5», «12.5», пусто -> null. Запятая = десятичный разделитель. */
export function parseNumber(input: string | number | null | undefined): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  if (input === null || input === undefined) return null;
  const s = input.replace(/[\s ]/g, "").replace(",", ".");
  if (!s || !/^-?\d*\.?\d*$/.test(s) || s === "." || s === "-") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Цена из поля ввода в евро (число с двумя знаками) или null. */
export function parsePriceEuro(input: string | number | null | undefined): number | null {
  const c = parseMoney(input);
  return c === null ? null : c / 100;
}

/** Заготовка строк КП из результата замера (дальше строки правятся руками, обратной синхронизации нет). */
export function linesFromItems(items: OrderItem[]): QuoteLine[] {
  return items.map((it) => {
    const size = it.widthCm && it.heightCm ? `, ${it.widthCm}×${it.heightCm} см` : "";
    const win = it.windows > 1 ? `, окон: ${it.windows}` : "";
    const fab = it.fabric ? `, ${it.fabric}` : "";
    const title = [it.room?.trim(), it.kind?.trim()].filter(Boolean).join(": ") + fab + win + size;
    return { title: title || "Позиция", qty: 1, unit: "шт", price: it.price ?? 0 };
  });
}

export const QUOTE_UNITS = ["шт", "м", "м²", "полотно", "комплект", "услуга"];
