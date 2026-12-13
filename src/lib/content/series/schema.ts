/** Request shapes of a series (API ↔ picker). */
import { z } from "zod";

const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const SeriesSpecSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("rule"),
    rule: z.object({ freq: z.enum(["weekly", "daily", "weekdays"]), interval: z.number().int().min(1).max(2), byWeekday: z.array(z.number().int().min(1).max(7)).max(7), time: Hm, startDate: Ymd, untilDate: Ymd }),
    exdates: z.array(Ymd).max(400).optional(),
  }),
  z.object({ mode: z.literal("dates"), dates: z.array(Ymd).min(1).max(200), time: Hm, times: z.record(Ymd, Hm).optional(), exdates: z.array(Ymd).max(400).optional() }),
]);

export const StickerSchema = z.object({
  link: z.string().trim().max(500).regex(/^(https?:\/\/\S+)?$/i, "Ссылка должна начинаться с https://").optional(),
  note: z.string().trim().max(500).optional(),
});
