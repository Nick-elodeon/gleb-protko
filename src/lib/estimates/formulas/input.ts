/** The changed calculation formulas as an API body carries them (estimate's frozen `rules.formulas`). Pure. */
import { z } from "zod";

export const FormulaSetInput = z.record(z.string().max(60), z.object({ text: z.string().max(1000), version: z.number().int().min(1).max(100_000) })).refine((o) => Object.keys(o).length <= 100);
