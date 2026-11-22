/** Проверка формы тела POST /api/import/bitrix: {kind, items}. Сами объекты Bitrix не перечисляются поле за полем (там UF_*). */
import { z } from "zod";
import { BITRIX_KINDS, MAX_ITEMS, type BitrixKind } from "./protocol";

const Id = z.union([z.string().trim().min(1).max(64), z.number().int().nonnegative()]);
const Obj = z.record(z.string(), z.unknown());

const withId = Obj.and(z.object({ ID: Id }));
const ITEM: Record<BitrixKind, z.ZodType> = {
  users: withId, categories: withId, productSections: withId, products: withId, companies: withId, requisites: withId, bankDetails: withId,
  contacts: withId, leads: withId, deals: withId, activities: withId, timelineComments: withId,
  statuses: Obj.and(z.object({ ENTITY_ID: z.string().min(1).max(80), STATUS_ID: z.string().min(1).max(80) })),
  fields: z.object({ entity: z.enum(["deal", "lead", "contact", "company"]), fields: z.record(z.string().max(120), Obj) }),
  productRows: z.object({ ownerType: z.enum(["D", "L"]).default("D"), ownerId: Id, rows: z.array(Obj).max(500) }),
  smartItems: z.object({ entityTypeId: z.number().int().positive(), item: Obj.and(z.object({ id: Id })) }),
};

export const BitrixBody = z.object({ kind: z.enum(BITRIX_KINDS), items: z.array(z.unknown()).max(MAX_ITEMS) }).transform((b, ctx) => {
  const schema = ITEM[b.kind];
  const items: Record<string, unknown>[] = [];
  b.items.forEach((it, i) => {
    const r = schema.safeParse(it);
    if (!r.success) { for (const iss of r.error.issues) ctx.addIssue({ code: "custom", path: ["items", i, ...iss.path.map((p) => (typeof p === "symbol" ? String(p) : p))], message: iss.message }); return; }
    items.push(r.data as Record<string, unknown>);
  });
  return { kind: b.kind, items };
});
export type BitrixBodyT = z.infer<typeof BitrixBody>;
