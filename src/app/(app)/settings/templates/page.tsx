import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { ensureStarterTemplates } from "@/lib/crm/tasks";
import { PageHeader } from "@/components/ui";
import { TemplatesEditor } from "@/components/tasks/templates-editor";

export const dynamic = "force-dynamic";

/** Настройки → Шаблоны задач (SPEC §3.6): repeating processes as items and subtasks; «Создать из шаблона» in a task / order. */
export default async function Templates() {
  const s = await requireSession("viewer");
  await ensureStarterTemplates();
  const rows = await db().select().from(schema.taskTemplates).orderBy(asc(schema.taskTemplates.key));
  return (
    <div className="page-form">
      <PageHeader title="Шаблоны задач" back={{ href: "/settings", label: "Настройки" }}
        sub="Повторяющиеся процессы: замер, монтаж, пошив, смены Polar. Пункты с фото и числами, подзадачи с исполнителем по должности." />
      <TemplatesEditor initial={JSON.parse(JSON.stringify(rows))} canEdit={s.role === "owner" || s.role === "manager"} />
    </div>
  );
}
