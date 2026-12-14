import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { getScope, scopeBiz } from "@/lib/scope";
import { realiseHref } from "@/lib/content/d/realise-pure";
import { findOpenQuickIdea, openQuickIdea, virtualQuickIdea } from "@/lib/content/carousel/quick-idea";
import { realiseView } from "../../plan/realise/[id]/view";

export const dynamic = "force-dynamic";

/**
 * «Новая карусель» (owner 13.12: «выделить фотки, дать задание и всё»): every way to start a carousel («+ Создать» → Карусель, Студия,
 * «Сделать ещё одну такую») lands on the ONE «Сделать пост» screen of the plan — photos, «Что сделать», «Понял так», «Сделать». A start
 * without a plan idea gets its own quiet idea only when «Сделать» is pressed (redesign 13.12; one open per person and business is reused).
 */
export default async function NewCarouselPage({ searchParams }: { searchParams: Promise<{ biz?: string; again?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("staff");
  const flags = await loadFeatureFlags();
  if (flags["content.plan"] !== true) redirect(`/content/studio?format=carousel&advanced=1${sp.again ? `&again=${encodeURIComponent(sp.again)}` : ""}`);
  const writable = (["polar", "homestory"] as const).filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }));
  if (!writable.length) notFound();
  // `again`: that carousel's request and brand («Сделать ещё одну такую», «Изменить запрос»)
  const [again] = sp.again && /^[0-9a-f-]{36}$/iu.test(sp.again) ? await db().select({ brief: schema.posts.brief, caption: schema.posts.caption, business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, sp.again)) : [];
  const scoped = scopeBiz(await getScope()).filter((b): b is (typeof writable)[number] => (writable as readonly string[]).includes(b));
  const business: Business = (again && (writable as readonly string[]).includes(again.business) ? again.business
    : (writable as readonly string[]).includes(sp.biz ?? "") ? sp.biz : scoped[0] ?? writable[0]) as Business;
  // round 4: a carousel made without a typed request repeats from its caption (every finished carousel offers «Сделать ещё одну такую»)
  const brief = again?.brief?.trim() || again?.caption?.trim().slice(0, 1500) || "";
  // the person's open quick idea of this business (nothing started from it yet) is reused, with this request
  const open = await findOpenQuickIdea(s.userId, business);
  if (open) redirect(realiseHref(await openQuickIdea(s, business, brief), "carousel"));
  // redesign 13.12: no idea is created by opening this screen — only «Сделать» makes it (the API's `quickNew`)
  return realiseView(s, virtualQuickIdea(s.userId, business, brief), "carousel", flags, true);
}
