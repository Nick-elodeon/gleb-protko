/**
 * The `feedback` entity (SPEC §4.1): history, comments and chips of a rating. `entities.ts` registers this def next to the
 * others (requests-w4.md); this file does not import it (circular).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { EntityDef } from "../entities";
import type { FeedbackRow } from "../db/schema/feedback";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const feedbackEntityDef: EntityDef<FeedbackRow> = {
  type: "feedback", label: "Отзыв",
  href: (id) => `/feedback?open=${id}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.feedback).where(eq(schema.feedback.id, id)))[0] ?? null) : null),
  business: (r) => r.business,
  title: (r) => `Отзыв: ${r.rating} из 5${r.text ? ` — ${r.text.slice(0, 40)}${r.text.length > 40 ? "…" : ""}` : ""}`,
  owners: (r) => ({ handledBy: r.handledBy, createdBy: r.createdBy }),
  fields: {
    rating: { label: "Оценка", class: "C2" }, text: { label: "Текст", class: "C2" }, status: { label: "Статус", editable: true, kind: "status" },
    tags: { label: "Теги", editable: true }, publicOk: { label: "Можно публиковать" }, handledBy: { label: "Обработал", kind: "user" },
    taskId: { label: "Задача" }, labItemId: { label: "Идея" }, postId: { label: "Пост" }, createdAt: { label: "Создано", kind: "date" },
  },
};
