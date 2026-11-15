import { z } from "zod";
import { CHECKLIST_VALUE_TYPES, JOBS } from "@/lib/db/schema";

const Job = z.enum(JOBS).nullish().transform((v) => v ?? undefined);
export const TemplateItemZ = z.object({
  text: z.string().trim().min(1).max(300), valueType: z.enum(CHECKLIST_VALUE_TYPES).default("check"), required: z.boolean().optional(),
  metricKey: z.string().max(80).optional(), min: z.number().optional(), max: z.number().optional(), assigneeJob: Job, dueOffsetMin: z.number().int().optional(),
});
export const TemplateSubtaskZ = z.object({ title: z.string().trim().min(1).max(300), assigneeJob: Job, dueOffsetDays: z.number().int().min(0).max(365).optional() });
export const TemplateBody = z.object({
  key: z.string().trim().min(2).max(80).regex(/^[a-z0-9_.-]+$/i, "Ключ шаблона: латиница, цифры, точка, например hs.measure"),
  title: z.string().trim().min(1).max(200), business: z.enum(["polar", "homestory"]).nullable().optional(),
  defaultAssigneeJob: z.enum(JOBS).nullable().optional(), dueOffsetMin: z.number().int().min(0).max(525600).nullable().optional(),
  needsReview: z.boolean().optional(), items: z.array(TemplateItemZ).max(50).default([]), subtasks: z.array(TemplateSubtaskZ).max(20).default([]),
  active: z.boolean().optional(),
});
