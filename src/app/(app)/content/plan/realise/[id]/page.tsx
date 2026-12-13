import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
type Idea = Awaited<ReturnType<typeof import("@/lib/content/d/ideas").getIdea>>;
import type { Business } from "@/lib/db/schema";
import { getIdea, ideaAssets, ideaView } from "@/lib/content/d/ideas";
import { ideaRequest, realiseState } from "@/lib/content/d/realise";
import { isRealiseFormat, suggestRealisePhotos, suggestRealiseVideos, type RealiseFormat, type RealiseLang } from "@/lib/content/d/realise-pure";
import { ideaLanguageOf } from "@/lib/content/d/plan-language";
import { getBrand } from "@/lib/posts";
import { businessPhotoRows, toMaterialPhoto } from "@/lib/pool/business-photos";
import { ideaBusinessChoices, chooseIdeaBusiness } from "@/lib/content/d/idea-business";
import { BIZ_LABEL } from "@/components/ads/google/labels";
import { ChooseBusiness } from "./choose-business";
import { QUICK_CAROUSEL_SOURCE } from "@/lib/content/carousel/quick-start";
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
  const found = await getIdea(s, id).catch(() => null);
  if (!found || found.source === "threads") notFound();
  let idea: Idea = found;
  if (!idea.business) {
    // an idea with no business asks once (only the businesses the person may use; a single one is taken at once), saves the answer on the idea
    const choices = ideaBusinessChoices(s);
    if (choices.length === 0) notFound();
    if (choices.length === 1) idea = await chooseIdeaBusiness(s, idea.id, choices[0]!);
    else return <ChooseBusiness ideaId={idea.id} title={idea.title} choices={choices.map((b) => ({ id: b, name: BIZ_LABEL[b] }))} />;
  }
  const business = idea.business as Business;
  const canWrite = can(s, "content.write", { business });
  const own = ideaLanguageOf(idea.details, idea.title);
  const langs: RealiseLang[] = ["lv", "ru", "en"];
  // a quick carousel («+ Создать», Студия): no plan text to prefill — the person's own «Что сделать» (or the earlier carousel's request)
  const quick = idea.source === QUICK_CAROUSEL_SOURCE ? String((idea.details as { quickBrief?: unknown } | null)?.quickBrief ?? "") : null;
  const requests = quick != null ? { lv: quick, ru: quick, en: quick } : Object.fromEntries(await Promise.all(langs.map(async (l) => [l, await ideaRequest(idea, l)] as const))) as Record<RealiseLang, string>;

  // the business's own pool photos and «Общее» (never the other brand's), newest first
  const photoRows = await businessPhotoRows(business);
  const photos: RealisePhoto[] = photoRows.map(toMaterialPhoto);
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
    planPick: quick != null ? [] : sugPhotos,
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
      speechLanguage={speechLanguage} quick={quick != null}
      photos={photos} videos={videos} suggested={{ photos: quick != null ? [] : suggestedPhotos, videos: suggestedVideos }} videoOn={flags["content.video"] === true}
    />
  );
}
