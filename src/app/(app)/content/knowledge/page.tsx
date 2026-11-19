import { notFound, redirect } from "next/navigation";
import { and, desc, eq, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getScope } from "@/lib/scope";
import { getKit, brandReadinessOf, TONE_PRESETS } from "@/lib/content/carousel/brand";
import { listSources, listItems, catalogCounts } from "@/lib/content/carousel/catalog";
import { KnowledgeView } from "./knowledge-view";
import { learnState } from "@/lib/content/style-learn-run";

export const dynamic = "force-dynamic";

/** «Знания бренда» (rows 2–4, 40–43, 55–59): brand kit, tone, knowledge, catalog. Owned by package B. */
export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ business?: string; tab?: string }> }) {
  const flags = await loadFeatureFlags();
  if (!flags["content.knowledge"]) notFound();
  // review-5b: a viewer (no content.write) gets «нет страницы», not a 500 from a thrown 403.
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const scope = await getScope();
  const mine = (["polar", "homestory"] as const).filter((b) => can(s, "content.write", { business: b }));
  if (!mine.length) notFound();
  const business = mine.find((b) => b === sp.business) ?? mine.find((b) => b === scope) ?? mine[0]!;
  const [kit, readiness, sources, items, counts, logos, learned] = await Promise.all([
    getKit(business), brandReadinessOf(business), listSources(business), listItems(business, { limit: 100 }), catalogCounts(business),
    db().select({ id: schema.assets.id, key: schema.assets.storageKey }).from(schema.assets).where(and(eq(schema.assets.kind, "image"), eq(schema.assets.visibility, "public"), ne(schema.assets.source, "render"))).orderBy(desc(schema.assets.createdAt)).limit(24),
    learnState(business),
  ]);
  return (
    <KnowledgeView
      business={business} businesses={mine} kit={kit} readiness={readiness} tones={TONE_PRESETS.map((t) => ({ id: t.id, label: t.label.ru, text: t.text.ru }))}
      canWrite editor={Boolean(flags["content.editor"])} owner={can(s, "content.publish", { business })} initialTab={sp.tab}
      sources={sources.map((x) => ({ id: x.id, kind: x.kind, url: x.url, title: x.title, status: x.status, error: x.error, itemCount: x.itemCount }))}
      items={items.map((i) => ({ id: i.id, title: i.title, status: i.status, priceCents: i.priceCents, url: i.url, category: null }))}
      counts={counts} logos={logos}
      learned={{ status: learned.status, error: learned.error ?? null, applied: learned.applied, finishedAt: learned.finishedAt ?? null,
        versions: learned.versions.map((v) => ({ v: v.v, at: v.at, source: v.source, posts: v.posts, label: v.label, summary: v.summary, bestCommon: v.bestCommon, best: v.best.slice(0, 4).map((b) => ({ permalink: b.permalink, likes: b.likes, comments: b.comments, type: b.type })), colors: v.clusters.slice(0, 6).map((c) => c.hex) })) }}
    />
  );
}
