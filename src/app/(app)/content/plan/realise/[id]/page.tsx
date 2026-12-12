import { notFound } from "next/navigation";
import { and, desc, eq, isNull, like, notInArray, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getIdea, ideaAssets, ideaView } from "@/lib/content/d/ideas";
import { ideaRequest, realiseState } from "@/lib/content/d/realise";
import { isRealiseFormat, suggestRealisePhotos, suggestRealiseVideos, type RealiseFormat, type RealiseLang } from "@/lib/content/d/realise-pure";
import { ideaLanguageOf } from "@/lib/content/d/plan-language";
import { libraryMaterial } from "@/lib/pool/published-import";
import { getBrand } from "@/lib/posts";
import { RealiseScreen, type RealisePhoto, type RealiseVideo } from "./realise-screen";

export const dynamic = "force-dynamic";

/**
 * «Реализовать» идею плана: ONE screen prefilled from the idea — what to make (its format), the idea's text as the request, its business
 * (fixed: never mixed), its language; only the videos / photos are left to pick, then one button. The state (in work / draft ready /
 * published) is the server's: a reload, another device or a closed tab never lose it.
 */
export default async function RealisePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const s = await requireSession("viewer");
  const flags = await loadFeatureFlags();
  if (flags["content.plan"] !== true || !/^[0-9a-f-]{36}$/iu.test(id)) notFound();
  const idea = await getIdea(s, id).catch(() => null);
  if (!idea || !idea.business || idea.source === "threads") notFound();
  const business = idea.business;
  const canWrite = can(s, "content.write", { business });
  const own = ideaLanguageOf(idea.details, idea.title);
  const langs: RealiseLang[] = ["lv", "ru", "en"];
  const requests = Object.fromEntries(await Promise.all(langs.map(async (l) => [l, await ideaRequest(idea, l)] as const))) as Record<RealiseLang, string>;

  // the business's own pool photos and «Общее» (never the other brand's), newest first
  const M = schema.materialItems, A = schema.assets;
  const photoRows = await db().select({ m: M, a: A }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(isNull(M.deletedAt), isNull(A.deletedAt), libraryMaterial(), like(A.storageKey, "pool/%"), notInArray(M.state, ["trashed", "archived"]), eq(A.kind, "image"), or(isNull(M.business), eq(M.business, business))))
    .orderBy(desc(M.createdAt)).limit(600);
  const photos: RealisePhoto[] = photoRows.map(({ m, a }) => ({ assetId: a.id, thumb: `/api/pool/${m.id}/thumb`, src: `/api/pool/${m.id}/preview`, createdAt: m.createdAt.toISOString(), description: a.description ?? m.description ?? null }));
  const { recentVideoMaterials } = await import("@/lib/video-editor/from-materials");
  const { speechWordCounts } = await import("@/lib/video-editor/speech-store");
  const vids = (await recentVideoMaterials(s, 300)).filter((m) => !m.business || m.business === business);
  const speech = await speechWordCounts(vids.map((m) => m.assetId)).catch(() => new Map<string, number>());
  const videos: RealiseVideo[] = vids.map((m) => ({ id: m.id, assetId: m.assetId, name: m.title || m.name || "video", bytes: m.bytes, durationSec: m.durationSec, business: m.business, createdAt: m.createdAt.toISOString(), speechWords: speech.get(m.assetId), ...(m.lost ? { lost: true } : {}) }));

  // what the plan already chose for this idea (its materials, else the best match of the pool): preselected, the person may change it
  const [sugVideoAssets, sugPhotos] = await Promise.all([
    ideaAssets({ ...idea, format: "reel" }).catch(() => [] as string[]),
    ideaAssets({ ...idea, format: "carousel" }).catch(() => [] as string[]),
  ]);
  const sugRows = sugVideoAssets.map((aid) => vids.find((v) => v.assetId === aid && !v.lost)).filter((x): x is (typeof vids)[number] => !!x);
  // never two copies of the same footage, never a 4+ minute video as b-roll
  const suggestedVideos = suggestRealiseVideos(sugRows.map((v) => ({ id: v.id, durationSec: v.durationSec, bytes: v.bytes, width: v.width, height: v.height, sha: v.sha256, speechWords: speech.get(v.assetId) })));
  // the same for photos (owner 12.12: videos came preselected, photos not): the plan's own pick, else the photos of this screen that share a
  // subject with the idea (title, hook, the request) by their AI description / tags — the person sees them and may change the pick
  const suggestedPhotos = suggestRealisePhotos({
    planPick: sugPhotos,
    photos: photoRows.map(({ m, a }) => ({ assetId: a.id, safe: !m.sensitive && !m.minorsPossible, text: `${m.title ?? ""} ${a.description ?? m.description ?? ""} ${(m.tagsAi ?? []).join(" ")} ${(m.tagsManual ?? []).join(" ")}` })),
    topic: `${idea.title} ${idea.hook ?? ""} ${requests[own]}`,
  });
  const brand = await getBrand(business).catch(() => null);
  // «Язык видео» (Reels): the language the idea is written in when it says so, else the business's first language; the screen then
  // prefers this business's remembered «Язык видео» of «Новый ролик» (Polar often speaks Russian under Latvian captions)
  const brandLang = (brand?.defaultLanguages?.[0] ?? own) as RealiseLang;
  const explicit = (idea.details as { language?: unknown } | null)?.language;
  const speechLanguage: RealiseLang = explicit === "lv" || explicit === "ru" || explicit === "en" ? explicit : brandLang;
  const format: RealiseFormat = isRealiseFormat(sp.format) ? sp.format : isRealiseFormat(idea.format) ? idea.format : "carousel";
  const { aiReady } = await import("@/lib/ai");

  return (
    <RealiseScreen
      idea={ideaView(idea)} initialState={await realiseState(idea)} canWrite={canWrite} aiReady={await aiReady().catch(() => false)}
      format={format} ideaFormat={idea.format as RealiseFormat} language={own} requests={requests}
      speechLanguage={speechLanguage}
      photos={photos} videos={videos} suggested={{ photos: suggestedPhotos, videos: suggestedVideos }} videoOn={flags["content.video"] === true}
    />
  );
}
