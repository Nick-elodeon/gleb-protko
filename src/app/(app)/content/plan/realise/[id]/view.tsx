import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
type Idea = Awaited<ReturnType<typeof import("@/lib/content/d/ideas").getIdea>>;
import type { Business } from "@/lib/db/schema";
import { ideaAssets, ideaView } from "@/lib/content/d/ideas";
import { ideaRequest, realiseState } from "@/lib/content/d/realise";
import { isRealiseFormat, plainIdeaRequest, suggestRealisePhotos, suggestRealiseVideos, type RealiseFormat, type RealiseLang } from "@/lib/content/d/realise-pure";
import { t } from "@/i18n";
import { ideaLanguageOf } from "@/lib/content/d/plan-language";
import { getBrand } from "@/lib/posts";
import { businessPhotoRows, toMaterialPhoto } from "@/lib/pool/business-photos";
import { QUICK_CAROUSEL_SOURCE } from "@/lib/content/carousel/quick-start";
import { returnLabel } from "@/lib/ui/return-to";
import { RealiseScreen, type RealisePhoto, type RealiseVideo } from "./realise-screen";

/**
 * The screen of one idea, loaded for the person (the idea's business is known). Shared with `/content/carousel/new`, which shows it for a
 * quick carousel that has no idea yet (`virtual`: nothing is read or written for the idea until «Сделать», redesign 13.12).
 */
/** «Что сделать» without a ready idea text: one sentence in the words of the format (realise-pure: the same line for every caller). */
const PLAIN_LINE: Record<RealiseFormat, () => string> = {
  reel: () => t("content.realise.plain.reel"), carousel: () => t("content.realise.plain.carousel"),
  post: () => t("content.realise.plain.post"), story: () => t("content.realise.plain.story"),
};
export const plainFormatLine = (format: RealiseFormat): string => PLAIN_LINE[format]();

export async function realiseView(s: Awaited<ReturnType<typeof requireSession>>, idea: Idea, wantFormat: string | undefined, flags: Record<string, boolean>, virtual = false, returnTo: string | null = null) {
  const sp = { format: wantFormat };
  const business = idea.business as Business;
  const canWrite = can(s, "content.write", { business });
  const own = ideaLanguageOf(idea.details, idea.title);
  const langs: RealiseLang[] = ["lv", "ru", "en"];
  // a quick carousel («+ Создать», Студия): no plan text to prefill — the person's own «Что сделать» (or the earlier carousel's request)
  const quick = idea.source === QUICK_CAROUSEL_SOURCE ? String((idea.details as { quickBrief?: unknown } | null)?.quickBrief ?? "") : null;
  // round 2: «Что сделать» shows the idea in plain words of the screen's language (title + 1–3 sentences), never the technical brief —
  // the brief goes to the builders from the server as hidden context (`realiseIdea`)
  // round 7: the line speaks the format's words — a carousel «главное — на первом слайде», a Reels «в первых секундах» (it said seconds for a carousel)
  const lineFormat: RealiseFormat = isRealiseFormat(sp.format) ? sp.format : isRealiseFormat(idea.format) ? idea.format : "carousel";
  const formatLine = plainFormatLine(lineFormat);
  const plain = plainIdeaRequest({ title: idea.title, hook: idea.hook, details: idea.details as Record<string, unknown> | null }, { uiCyrillic: /[\u0400-\u04FF]/u.test(formatLine), formatLine });
  const requests = quick != null ? { lv: quick, ru: quick, en: quick } : Object.fromEntries(langs.map((l) => [l, plain] as const)) as Record<RealiseLang, string>;
  const brief = quick != null ? "" : await ideaRequest(idea, own);

  // the business's own pool photos and «Общее» (never the other brand's), newest first
  const photoRows = await businessPhotoRows(business);
  const photos: RealisePhoto[] = photoRows.map(toMaterialPhoto);
  const { recentVideoMaterials } = await import("@/lib/video-editor/from-materials");
  const { speechWordCounts } = await import("@/lib/video-editor/speech-store");
  const vids = (await recentVideoMaterials(s, 300)).filter((m) => !m.business || m.business === business);
  const speech = await speechWordCounts(vids.map((m) => m.assetId)).catch(() => new Map<string, number>());
  const videos: RealiseVideo[] = vids.map((m) => ({ id: m.id, assetId: m.assetId, name: m.title || m.name || "video", bytes: m.bytes, durationSec: m.durationSec, business: m.business, createdAt: m.createdAt.toISOString(), speechWords: speech.get(m.assetId), ...(m.lost ? { lost: true } : {}) }));

  // what the plan already chose for this idea (its materials, else the best match of the pool): preselected, the person may change it
  const [sugVideoAssets, sugPhotos] = virtual ? [[] as string[], [] as string[]] : await Promise.all([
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
    topic: `${idea.title} ${idea.hook ?? ""} ${requests[own]} ${brief}`,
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
      speechLanguage={speechLanguage} quick={quick != null} quickNew={virtual ? { business, brief: quick ?? "" } : undefined}
      back={returnTo ? { href: returnTo, label: returnLabel(returnTo) } : undefined}
      photos={photos} videos={videos} suggested={{ photos: quick != null ? [] : suggestedPhotos, videos: suggestedVideos }} videoOn={flags["content.video"] === true}
    />
  );
}
