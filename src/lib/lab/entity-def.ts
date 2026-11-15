/**
 * The `lab_item` entity definition (SPEC §4.1). No import of `@/lib/entities` here (it would be circular): `entities.ts`
 * registers this def next to the others (requests-w3.md), and `lab/entity.ts` registers it for every process that loads the lab.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { EntityDef } from "../entities";
import type { LabItem } from "../db/schema";
import { labCode } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const labItemEntityDef: EntityDef<LabItem> = {
  type: "lab_item", label: "Эксперимент",
  href: (id) => `/lab/${id}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.labItems).where(eq(schema.labItems.id, id)))[0] ?? null) : null),
  business: (r) => r.business,
  title: (r) => `${labCode(r.number)} ${r.title}`,
  owners: (r) => ({ ownerId: r.ownerId, createdBy: r.createdBy }),
  fields: {
    title: { label: "Название", editable: true, class: "C0" }, step: { label: "Шаг", kind: "status" }, statusNote: { label: "Пометка" },
    verdict: { label: "Вердикт" }, ownerId: { label: "Ответственный", editable: true, kind: "user" }, business: { label: "Бизнес", editable: true },
    startedAt: { label: "Старт", kind: "date" }, endsAt: { label: "Финиш", kind: "date" }, data: { label: "Содержание", editable: true, class: "C0" },
    if: { label: "Если" }, then: { label: "То" }, because: { label: "Потому что" }, metric_key: { label: "Метрика" }, baseline: { label: "Было" }, target: { label: "Цель" },
    success_rule: { label: "Успех" }, stop_rule: { label: "Убираем" }, duration_days: { label: "Срок, дн" }, budget_cents: { label: "Бюджет, центы" },
    touches_price: { label: "Цена или оффер" }, variants: { label: "Варианты" }, channel: { label: "Канал" }, audience: { label: "Аудитория" },
    prep_tasks: { label: "Задачи подготовки" }, content_briefs: { label: "Материалы" }, risks: { label: "Риски" }, reject_reason: { label: "Причина отказа" },
    early_reason: { label: "Почему раньше срока" }, body: { label: "Описание" },
  },
};
