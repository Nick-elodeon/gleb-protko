import { notFound, redirect } from "next/navigation";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { getScope, scopeBiz } from "@/lib/scope";
import { createIdea } from "@/lib/content/d/ideas";
import { realiseHref } from "@/lib/content/d/realise-pure";
import { QUICK_CAROUSEL_SOURCE, quickCarouselTitle } from "@/lib/content/carousel/quick-start";

export const dynamic = "force-dynamic";

/**
 * «Новая карусель» (owner 13.12: «выделить фотки, дать задание и всё»): every way to start a carousel («+ Создать» → Карусель, Студия,
 * «Сделать ещё одну такую») lands on the ONE «Реализовать» screen of the plan — photos, «Что сделать», «Понял так», «Сделать». A start
 * without a plan idea gets its own quiet idea (one open per person and business is reused, never a pile of empty ones).
 */
export default async function NewCarouselPage({ searchParams }: { searchParams: Promise<{ biz?: string; again?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("staff");
  const flags = await loadFeatureFlags();
  if (flags["content.plan"] !== true) redirect(`/content/studio?format=carousel&advanced=1${sp.again ? `&again=${encodeURIComponent(sp.again)}` : ""}`);
  const writable = (["polar", "homestory"] as const).filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }));
  if (!writable.length) notFound();
  // `again`: that carousel's request and brand («Сделать ещё одну такую», «Изменить запрос»)
  const [again] = sp.again && /^[0-9a-f-]{36}$/iu.test(sp.again) ? await db().select({ brief: schema.posts.brief, business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, sp.again)) : [];
  const scoped = scopeBiz(await getScope()).filter((b): b is (typeof writable)[number] => (writable as readonly string[]).includes(b));
  const business: Business = (again && (writable as readonly string[]).includes(again.business) ? again.business
    : (writable as readonly string[]).includes(sp.biz ?? "") ? sp.biz : scoped[0] ?? writable[0]) as Business;
  const brief = again?.brief?.trim() ?? "";
  // an open quick idea of this person and business (nothing started from it yet) is reused
  const [open] = await db().select({ id: schema.contentIdeas.id }).from(schema.contentIdeas).where(and(
    eq(schema.contentIdeas.business, business), eq(schema.contentIdeas.source, QUICK_CAROUSEL_SOURCE), isNull(schema.contentIdeas.postId),
    sql`${schema.contentIdeas.details}->>'quickBy' = ${s.userId}`, sql`not (coalesce(${schema.contentIdeas.details}, '{}'::jsonb) ? 'realise')`,
  )).orderBy(desc(schema.contentIdeas.createdAt)).limit(1);
  let id = open?.id;
  if (id) {
    await db().update(schema.contentIdeas).set({ title: quickCarouselTitle(brief), details: sql`coalesce(${schema.contentIdeas.details}, '{}'::jsonb) || ${JSON.stringify({ quickBrief: brief })}::jsonb`, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, id));
  } else {
    id = (await createIdea(s, { business, title: quickCarouselTitle(brief), format: "carousel", source: QUICK_CAROUSEL_SOURCE, details: { quickBrief: brief, quickBy: s.userId } })).id;
  }
  redirect(realiseHref(id, "carousel"));
}
