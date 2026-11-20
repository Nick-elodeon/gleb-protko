import Link from "next/link";
import { desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { Pill } from "@/components/ui";
import { labCode } from "@/lib/lab/types";
import { AB_CHANGES, AB_METRICS } from "@/lib/lab/content-ab-core";
import { ContentAbForm, AttachPost, type PostOpt } from "@/components/lab/content-ab-form";

export const dynamic = "force-dynamic";
const STEP: Record<string, string> = { hypothesis: "Гипотеза", plan: "План", running: "Идёт", result: "Итог", decision: "Решение", closed: "Закрыт", cancelled: "Отменён" };
const VERDICT: Record<string, string> = { works: "Работает", doesnt: "Не работает", unclear: "Пока неясно", no_data: "Мало данных" };

/** /lab/content-ab — A/B идей контента: два поста, одно изменение, метрика из статистики Instagram, вердикт считает код. */
export default async function ContentAb() {
  const s = await requireSession("viewer");
  const write = can(s, "entity.write", { type: "lab_item", business: null });
  const rows = await db().select().from(schema.posts).where(inArray(schema.posts.business, s.businesses)).orderBy(desc(schema.posts.createdAt)).limit(80);
  const posts: PostOpt[] = rows.map((p) => ({ id: p.id, business: p.business, label: `${(p.caption || p.brief || "Без текста").replace(/\s+/g, " ").slice(0, 50)} · ${p.publishedAt ? p.publishedAt.toISOString().slice(0, 10) : p.status}` }));
  const items = (await db().select().from(schema.labItems).where(eq(schema.labItems.kind, "experiment")).orderBy(desc(schema.labItems.createdAt)).limit(100))
    .filter((i) => (i.data as { content_ab?: unknown } | null)?.content_ab && (!i.business || s.businesses.includes(i.business)));
  const ab = (i: (typeof items)[number]) => (i.data as { content_ab: { change: keyof typeof AB_CHANGES; metric: keyof typeof AB_METRICS; variants: { A: { post_id?: string | null }; B: { post_id?: string | null } } } }).content_ab;
  return (
    <div className="mx-auto max-w-[1100px]">
      <h1 className="h1 mb-1">A/B идей контента</h1>
      <p className="mb-4 text-sm text-muted">Идея, гипотеза, два поста с одним изменением, метрика из статистики. Итог считает код; одно сравнение двух постов — наблюдение, а не закон. <Link href="/lab" className="font-semibold text-primary">К Лаборатории</Link></p>
      {write && <ContentAbForm posts={posts} businesses={s.businesses} changes={Object.fromEntries(Object.entries(AB_CHANGES).map(([k, l]) => [k, { label: l }]))} metrics={Object.fromEntries(Object.entries(AB_METRICS).map(([k, m]) => [k, { label: m.label, hint: m.hint }]))} />}
      {items.length === 0 ? <div className="card px-6 py-8 text-sm text-muted">Тестов пока нет. Создайте первый: выберите, что меняете во втором посте, и привяжите два поста одного бренда.</div> : (
        <ul className="space-y-3">{items.map((i) => { const c = ab(i); const opts = posts.filter((p) => p.business === i.business); return (
          <li key={i.id} className="card p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2"><Link href={`/lab/${i.id}`} className="font-semibold text-primary">{labCode(i.number)} {i.title}</Link><Pill tone={i.step === "closed" ? "ok" : "neutral"}>{STEP[i.step] ?? i.step}</Pill>{i.verdict && <Pill tone={i.verdict === "works" ? "ok" : i.verdict === "doesnt" ? "warn" : "neutral"}>{VERDICT[i.verdict] ?? i.verdict}</Pill>}</div>
            <p className="mt-1 text-muted">Меняется: {AB_CHANGES[c.change]} · Метрика: {AB_METRICS[c.metric].label}</p>
            {write && i.step !== "closed" && i.step !== "cancelled" ? <div className="mt-2 flex flex-wrap gap-3"><AttachPost itemId={i.id} variant="A" posts={opts} current={c.variants.A.post_id ?? null} /><AttachPost itemId={i.id} variant="B" posts={opts} current={c.variants.B.post_id ?? null} /></div> : null}
          </li>); })}</ul>)}
    </div>
  );
}
