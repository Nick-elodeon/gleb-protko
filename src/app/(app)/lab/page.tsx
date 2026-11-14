import { desc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { Board } from "./board";

export const dynamic = "force-dynamic";

export default async function Lab() {
  const rows = await db().select().from(schema.hypotheses).orderBy(desc(schema.hypotheses.updatedAt));
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header>
        <h1 className="h1">Лаборатория гипотез</h1>
        <p className="mt-1 text-sm text-muted">Идея → гипотеза «Если…, то…» → тест со сроком и метрикой → результат → решение: масштабировать, доработать или закрыть.</p>
      </header>
      <Board initial={rows.map((h) => ({ ...h, createdAt: h.createdAt.toISOString(), updatedAt: h.updatedAt.toISOString() }))} />
    </div>
  );
}
