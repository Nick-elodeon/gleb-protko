/**
 * Привязка поста, рассылки или сделки к идее/эксперименту лаборатории, варианту и UTM (3C). Одна строка на объект в
 * `lab_bindings`: чужие таблицы колонок не получают. Лаборатория (3B) читает `bindingsOf(labItemId)`, чтобы собрать результаты по вариантам.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { LabBinding } from "../db/schema";

export type BindingEntity = "post" | "campaign" | "deal";
export type Utm = { source?: string | null; medium?: string | null; campaign?: string | null; content?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** UTM — латиница, цифры и `_ - .` (как в аналитике); остальное заменяется на `_`. */
export const cleanUtm = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return t || null;
};

export async function setBinding(input: { entityType: BindingEntity; entityId: string; labItemId?: string | null; variant?: string | null; utm?: Utm; actorId?: string | null }): Promise<LabBinding> {
  if (input.labItemId && !UUID.test(input.labItemId)) throw new RangeError("Неверный идентификатор эксперимента.");
  const variant = (input.variant ?? "all").trim().slice(0, 40) || "all";
  const values = {
    entityType: input.entityType, entityId: input.entityId, labItemId: input.labItemId ?? null, variant,
    utmSource: cleanUtm(input.utm?.source), utmMedium: cleanUtm(input.utm?.medium), utmCampaign: cleanUtm(input.utm?.campaign), utmContent: cleanUtm(input.utm?.content),
    updatedBy: input.actorId ?? null, updatedAt: new Date(),
  };
  const [row] = await db().insert(schema.labBindings).values(values)
    .onConflictDoUpdate({ target: [schema.labBindings.entityType, schema.labBindings.entityId], set: values }).returning();
  return row;
}

export async function getBinding(entityType: BindingEntity, entityId: string): Promise<LabBinding | null> {
  const [r] = await db().select().from(schema.labBindings).where(and(eq(schema.labBindings.entityType, entityType), eq(schema.labBindings.entityId, entityId)));
  return r ?? null;
}

export async function clearBinding(entityType: BindingEntity, entityId: string): Promise<void> {
  await db().delete(schema.labBindings).where(and(eq(schema.labBindings.entityType, entityType), eq(schema.labBindings.entityId, entityId)));
}

/** Все объекты эксперимента (по вариантам). */
export async function bindingsOf(labItemId: string): Promise<LabBinding[]> {
  return db().select().from(schema.labBindings).where(eq(schema.labBindings.labItemId, labItemId));
}

/** Добавить UTM к ссылке (уже имеющиеся параметры не перезаписываются). */
export function withUtm(url: string, b: Pick<LabBinding, "utmSource" | "utmMedium" | "utmCampaign" | "utmContent">): string {
  const u = new URL(url);
  for (const [k, v] of [["utm_source", b.utmSource], ["utm_medium", b.utmMedium], ["utm_campaign", b.utmCampaign], ["utm_content", b.utmContent]] as const) if (v && !u.searchParams.has(k)) u.searchParams.set(k, v);
  return u.toString();
}
