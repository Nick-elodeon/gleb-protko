/**
 * Урок из рекламы и из контент-экспериментов (package F): кандидат в `design_lessons` с областью `ads` / `caption` →
 * «Решения» (`content.lesson`) → владелец включает. Урок дизайна (`area = design`) включает пакет C: его правило —
 * версия набора уроков и показ на экране проверки, здесь его не трогаем.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Approval } from "../../db/schema";

/** `content.lesson` approved: activate a lesson that is not a design lesson. Returns false when it is a design lesson (C's job). */
export async function activateNonDesignLesson(a: Approval): Promise<boolean> {
  const id = (a.payload as { lessonId?: string }).lessonId ?? a.entityId;
  if (!id) return false;
  const [l] = await db().select().from(schema.designLessons).where(eq(schema.designLessons.id, id));
  if (!l || l.area === "design") return false;
  if (l.status === "candidate") await db().update(schema.designLessons).set({ status: "active", updatedAt: new Date() }).where(and(eq(schema.designLessons.id, id), eq(schema.designLessons.status, "candidate")));
  return true;
}
