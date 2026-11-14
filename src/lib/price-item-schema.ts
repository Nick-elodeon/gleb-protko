import { z } from "zod";
import { moneyCents } from "@/lib/homestory-schemas";
export const ItemBody = z.object({
  group: z.string().trim().max(60).default(""), name: z.string().trim().min(1, "Введите название позиции").max(120),
  unit: z.string().trim().min(1).max(20).default("шт"), price: moneyCents.refine((c) => c >= 0 && c <= 1_000_000_000, "Цена от 0 до 10 000 000 €"),
  active: z.boolean().default(true), sort: z.number().int().min(0).max(100000).default(0),
});
