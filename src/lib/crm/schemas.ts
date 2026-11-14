import { z } from "zod";

/** Mailing audience filter (shared by the campaign API routes). */
export const SegmentSchema = z.object({
  tags: z.array(z.string().max(40)).max(30).optional(), inactiveDays: z.number().int().min(1).max(3650).optional(), minVisits: z.number().int().min(0).max(1000).optional(),
  hasOrderKind: z.enum(["cleaning", "sewing"]).optional(), language: z.enum(["lv", "ru", "en"]).optional(),
});
