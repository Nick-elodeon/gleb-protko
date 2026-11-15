import { z } from "zod";
import { parseRigaLocal } from "./time";
import { parseMoney } from "./money";

/** Дата из формы: «2026-11-20T14:00» читается как время по Риге, ISO со смещением остаётся как есть. */
export const rigaDate = z.string().max(40).transform((v, ctx) => {
  try { return parseRigaLocal(v); } catch { ctx.addIssue({ code: "custom", message: "Неверная дата: ожидается ДД.ММ.ГГГГ ЧЧ:ММ" }); return z.NEVER; }
});

/** Сумма из формы: число или строка «1 240,50»; результат в центах. */
export const moneyCents = z.union([z.string().max(30), z.number()]).transform((v, ctx) => {
  const c = parseMoney(v);
  if (c === null) { ctx.addIssue({ code: "custom", message: "Сумма введена неверно: пример 120,50" }); return z.NEVER; }
  return c;
});

export const OrderItemSchema = z.object({
  room: z.string().max(80), windows: z.number().int().min(0).max(50),
  widthCm: z.number().positive().max(10000).optional(), heightCm: z.number().positive().max(10000).optional(),
  fabric: z.string().max(120).optional(), kind: z.string().max(80), price: z.number().min(0).max(10_000_000).optional(),
  pleat: z.string().max(60).optional(), note: z.string().max(500).optional(),
});
