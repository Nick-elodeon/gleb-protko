import { z } from "zod";
import { formOptional } from "@/lib/links";

/** Demo / diagnostics pages of the public zone: only with ALLOW_DEMO=1 or outside production. */
export const demoAllowed = () => process.env.ALLOW_DEMO === "1" || process.env.NODE_ENV !== "production";

export const DemoForm = z.object({
  name: formOptional(z.string().trim().max(80)),
  text: z.string().trim().min(2, "Напишите пару слов").max(2000),
});
