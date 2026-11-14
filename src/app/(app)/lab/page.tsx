import { desc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { Board } from "./board";

export const dynamic = "force-dynamic";

export default async function Lab() {
  const rows = await db().select().from(schema.hypotheses).orderBy(desc(schema.hypotheses.updatedAt));
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title="Лаборатория гипотез" sub="Идея → гипотеза «Если…, то…» → тест со сроком и метрикой → результат → решение: масштабировать, доработать или закрыть." />
      <Board initial={rows.map((h) => ({ ...h, createdAt: h.createdAt.toISOString(), updatedAt: h.updatedAt.toISOString() }))} />
    </div>
  );
}
