import { richIdeaBrief } from "@/lib/content/d/pure";
import { and, desc, eq, inArray, isNull, like, ne, notInArray, or } from "drizzle-orm";
import { MEDIA_KINDS, type MediaKind } from "@/lib/db/schema";
import { db, schema } from "@/lib/db";
import { libraryMaterial } from "@/lib/pool/published-import";
import { Studio } from "./studio";
import { getScope, scopeBiz } from "@/lib/scope";
import { getBrand } from "@/lib/posts";
import { aiReady } from "@/lib/ai";
import { parseRigaLocal } from "@/lib/time";
import { integrationStatus } from "@/lib/env";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { STYLE_PRESETS, STYLE_PRESET_IDS } from "@/lib/content-core";
import { brandReadinessOf } from "@/lib/content/carousel/brand";
import { isGeminiImageReady } from "@/lib/content/carousel/images";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { AdDraftPanel } from "./ad-draft-panel";
import { listAdDrafts } from "@/lib/marketing/ad-drafts";
import { PhotoToPost } from "./photo-to-post";
import { instagramState, studioProposal } from "@/lib/content/photo-post";
import { PHOTO_TEXT as PT } from "@/lib/content/photo-texts";
import Link from "next/link";
import { redirect } from "next/navigation";
import { realiseHref } from "@/lib/content/d/realise-pure";
import { studioCarouselRedirect } from "@/lib/content/carousel/quick-start";
import { t } from "@/i18n";
import { warmStt } from "@/lib/stt-config";
import { livePost } from "@/lib/content/live-posts";

export const dynamic = "force-dynamic";
/** Where a home composer request came from (posts.origin). */
const homeOrigins = ["style", "occasion", "trend", "niche", "best"];

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ proposal?: string; from?: string; idea?: string; new?: string; at?: string; format?: string; preset?: string; asset?: string; again?: string; brief?: string; briefRef?: string; biz?: string; lang?: string; assets?: string; autostart?: string; launch?: string; advanced?: string }> }) {
  const sp = await searchParams;
  // a plan idea is made on its ONE «Реализовать» screen (owner 12.12): old links `?idea=…&format=…` land there, nothing is lost on the way
  if (sp.idea && /^[0-9a-f-]{36}$/iu.test(sp.idea) && !sp.proposal && (await loadFeatureFlags())["content.plan"] === true) {
    const f = (["story", "post", "carousel", "reel"] as const).find((x) => x === sp.format) ?? null;
    redirect(realiseHref(sp.idea, f));
  }
  // «то же самое с каруселями» (owner 13.12): a plain carousel start lands on the ONE screen (photos, «Что сделать», «Сделать»)
  const toOne = (await loadFeatureFlags())["content.plan"] === true ? studioCarouselRedirect(sp) : null;
  if (toOne) redirect(toOne);
  const scope = await getScope();
  const session = await getSession();
  const flags = await loadFeatureFlags();
  const v2 = flags["ui.owner_v2"] === true;
  // [+] → «Пост из фото»: загрузка с телефона → сборка карусели → карточка «Опубликовать?» (D16, путь без бота).
  if (sp.from === "upload" && session) {
    const own = (["polar", "homestory"] as const).filter((b) => session.businesses.includes(b) && can(session, "content.write", { business: b, type: "post" }));
    if (own.length) {
      const ig = Object.fromEntries(await Promise.all(own.map(async (b) => [b, await instagramState(b)] as const)));
      return <PhotoToPost businesses={[...own]} defaultBusiness={scope === "homestory" ? "homestory" : "polar"} businessFixed={scope !== "all"} instagram={ig as never} />;
    }
  }
  const A = schema.assets, M = schema.materialItems;
  // `?proposal=<id>`: «Другой формат» с карточки «Пост из ваших фото»: те же фото уже выбраны, формат выбирает человек.
  const prop = sp.proposal && session ? await studioProposal(sp.proposal, session) : null;
  if (sp.proposal && !prop) {
    return <div className="card space-y-3 p-5"><p className="text-sm font-semibold">{PT.proposalGone}</p><Link href="/content/studio" className="btn-primary inline-block">{t("content.studio.otkrytStudiyu")}</Link></div>;
  }
  // M0-1: new uploads are private pool materials (thumbs through /api/pool, scoped by the user's businesses; «Общее» for all);
  // older public library uploads stay as they were (their /api/files links keep working).
  const pool: { a: typeof schema.assets.$inferSelect; m: typeof schema.materialItems.$inferSelect }[] = session && can(session, "pool.read") ? await db().select({ a: A, m: M }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(isNull(M.deletedAt), isNull(A.deletedAt), libraryMaterial(), like(A.storageKey, "pool/%"), notInArray(M.state, ["trashed", "archived"]), inArray(A.kind, [...MEDIA_KINDS]),
      or(isNull(M.business), inArray(M.business, session.businesses))))
    .orderBy(desc(M.createdAt)).limit(2000) : [];
  // фото серии могут быть вне выборки: добавляем их отдельно
  const missing = prop ? prop.assetIds.filter((id) => !pool.some(({ a }) => a.id === id)) : [];
  const extra = missing.length ? await db().select({ a: A, m: M }).from(M).innerJoin(A, eq(A.id, M.assetId)).where(and(inArray(A.id, missing), isNull(M.deletedAt), isNull(A.deletedAt))) : [];
  pool.push(...extra);
  const legacy = await db().select().from(A).where(and(notInArray(A.source, ["render", "ai"]), eq(A.visibility, "public"), inArray(A.kind, [...MEDIA_KINDS]), isNull(A.deletedAt))).orderBy(desc(A.createdAt)).limit(500);
  const assets = [
    // A video gets its poster from the worker; until then the tile shows only the «▶ видео» badge (no original in the grid).
    ...pool.map(({ a, m }) => {
      const noPoster = a.kind !== "image" && a.kind !== "video" && !a.thumbKey; // a video poster is made on the first request
      return { ...a, business: m.business as "polar" | "homestory" | null, createdAt: m.createdAt, capturedAt: m.capturedAt, thumb: noPoster ? null : `/api/pool/${m.id}/thumb`, src: noPoster ? "" : `/api/pool/${m.id}/preview` };
    }),
    ...legacy.map((a) => ({ ...a, business: null as "polar" | "homestory" | null, capturedAt: null as Date | null, thumb: null as string | null, src: `/api/files/${a.storageKey}` })),
  ].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
  // «Сделать пост» from a material card: that file preselected, its note as the brief, its brand.
  const fromPool = sp.asset ? pool.find(({ a }) => a.id === sp.asset) ?? null : null;
  // Ideas of the chosen business (and the ones nobody assigned yet), not of everyone.
  const scopeBusinesses = scopeBiz(scope).filter((b) => !session || session.businesses.includes(b));
  const ideas = await db().select().from(schema.contentIdeas).where(and(eq(schema.contentIdeas.used, false), or(isNull(schema.contentIdeas.business), inArray(schema.contentIdeas.business, scopeBusinesses)))).orderBy(schema.contentIdeas.createdAt).limit(40);
  const brands = { polar: await getBrand("polar"), homestory: await getBrand("homestory") };
  // «Сделать материал» from the plan / calendar: the idea by id (also a used one), only of the user's businesses.
  let idea = sp.idea ? ideas.find((i) => i.id === sp.idea) ?? null : null;
  if (!idea && sp.idea && /^[0-9a-f-]{36}$/i.test(sp.idea)) {
    const [row] = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.id, sp.idea));
    if (row && (row.business === null || scopeBusinesses.includes(row.business))) idea = row;
  }
  let at: string | null = null;
  try { at = sp.at ? parseRigaLocal(sp.at).toISOString() : null; } catch { at = null; }
  // the post lands on the idea's day and time unless the link says otherwise (only a future time: a past one would be refused)
  if (!at && idea?.plannedAt && idea.plannedAt.getTime() > Date.now()) at = idea.plannedAt.toISOString();
  // The idea's own language (its brief and the post follow it); the person may switch it in the studio: then the brief is rebuilt in that language
  const ideaLangRaw = (idea?.details as { language?: unknown } | null)?.language;
  const ideaLanguage = ideaLangRaw === "lv" || ideaLangRaw === "ru" || ideaLangRaw === "en" ? ideaLangRaw : undefined;
  const ideaBriefs = idea ? Object.fromEntries((["lv", "ru", "en"] as const).map((l) => [l, richIdeaBrief({ title: idea.title, hook: idea.hook, cta: idea.cta, format: idea.format, details: idea.details }, { language: l, cta: (idea.business ? (brands[idea.business].ctas as Record<string, string>)[l] : "") ?? "" })])) as Record<"lv" | "ru" | "en", string> : null;
  const ideaBrief = ideaBriefs ? ideaBriefs[ideaLanguage ?? "lv"] : "";
  // `?again=<post id>` (SA «Изменить запрос» on the «Остановлено» / error screen): that carousel's request, goal and brand, only of the user's businesses.
  const [againRow] = sp.again && /^[0-9a-f-]{36}$/i.test(sp.again) ? await db().select({ brief: schema.posts.brief, preset: schema.posts.preset, business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, sp.again)) : [];
  const again = againRow && (!session || (session.businesses.includes(againRow.business) && can(session, "content.write", { business: againRow.business }))) ? againRow : null;
  // `?preset=<id>` (from «Тренды → Стили → Создать в этом стиле», package D): a carousel with that goal preset preselected.
  const preset = STYLE_PRESET_IDS.find((id) => id === (sp.preset ?? again?.preset)) ?? null;
  const format = (["story", "post", "carousel", "reel"] as const).find((f) => f === sp.format) ?? (preset ? "carousel" : null) ?? (idea ? idea.format : null);
  const ai = await aiReady();
  // Home composer hand-off (SA `/create/carousel?brief|briefRef&brand&language&preset&autostart=1&from=`): the business must be the person's,
  // photos only of that business (never mixed), the request read as is (never translated or shortened beyond the API limit).
  const homeBiz = (sp.biz === "polar" || sp.biz === "homestory") && session?.businesses.includes(sp.biz) ? sp.biz : null;
  const homeLang = sp.lang === "lv" || sp.lang === "ru" || sp.lang === "en" ? sp.lang : undefined;
  const homeAssets = homeBiz && sp.assets ? sp.assets.split(",").filter((id) => pool.some(({ a, m }) => a.id === id && (m.business === homeBiz || m.business === null))).slice(0, 20) : [];
  const handoff = sp.format === "carousel" && (sp.brief || sp.briefRef) ? {
    autostart: sp.autostart === "1", briefRef: sp.briefRef && /^[a-z0-9-]{8,64}$/u.test(sp.briefRef) ? sp.briefRef : null,
    origin: (sp.from ?? "").split(",").find((o) => homeOrigins.includes(o)) ?? undefined,
    launch: sp.launch && /^[0-9a-f-]{36}$/u.test(sp.launch) ? sp.launch : undefined,
  } : null;
  const carousel = flags["content.carousel"] ? {
    presets: STYLE_PRESET_IDS.map((id) => ({ id, label: STYLE_PRESETS[id].label.ru, hint: STYLE_PRESETS[id].hint.ru })),
    geminiReady: await isGeminiImageReady(), voice: (await warmStt(), integrationStatus().stt),
    readiness: Object.fromEntries(await Promise.all((["polar", "homestory"] as const).map(async (b) => {
      const r = await brandReadinessOf(b);
      return [b, { ready: r.ready, done: r.done, required: r.required, missing: r.items.filter((i) => i.required && !i.done).map((i) => i.label) }] as const;
    }))),
  } : null;
  // M6-8: «Для объявления» (flag `content.ad_drafts`): ad copy drafts of the user's businesses; never sent to a cabinet
  const adBiz = session ? session.businesses.filter((b) => can(session, "content.write", { business: b, type: "post" })) : [];
  const adDrafts = flags["content.ad_drafts"] && session && adBiz.length ? await listAdDrafts(session, adBiz) : [];
  const adPosts = flags["content.ad_drafts"] && adBiz.length ? await db().select({ id: schema.posts.id, business: schema.posts.business, brief: schema.posts.brief, caption: schema.posts.caption })
    .from(schema.posts).where(and(inArray(schema.posts.business, adBiz), livePost())).orderBy(desc(schema.posts.createdAt)).limit(20) : [];
  // the brand the link or the header chose; without one (header «Все») the studio takes the brand last picked there (P2-20)
  const linkBiz = prop?.business ?? again?.business ?? fromPool?.m.business ?? idea?.business ?? homeBiz ?? null;
  return (
    <div className="space-y-5">
      {v2 && (
        <Link href="/content/studio?from=upload" className="card flex items-center justify-between gap-3 p-4 hover:bg-stone-2">
          <span><span className="block font-bold">{PT.title}</span><span className="block text-sm text-muted">{ai ? PT.entryAi : PT.entryNoAi}</span></span>
          <span className="btn-primary shrink-0">{PT.pick}</span>
        </Link>
      )}
      <div className="grid gap-3 sm:grid-cols-2" aria-label={t("content.studio.chtoSdelat")}>
        <Link href="/content/studio?format=carousel" className="card flex items-center justify-between gap-3 p-4 hover:bg-stone-2" data-testid="tile-carousel">
          <span><span className="block font-bold">{t("content.common.karusel")}</span><span className="block text-sm text-muted">{t("content.studio.neskolkoSlaydovSTekstom")}</span></span>
          <span className="btn-ghost shrink-0">{t("content.studio.sozdat")}</span>
        </Link>
        <Link href="/content/video" className="card flex items-center justify-between gap-3 p-4 hover:bg-stone-2" data-testid="tile-video">
          <span><span className="block font-bold">{t("content.studio.video")}</span><span className="block text-sm text-muted">{t("content.studio.montazhRolikaTitryRamka")}</span></span>
          <span className="btn-ghost shrink-0">{t("content.common.otkryt")}</span>
        </Link>
        {flags["content.video"] && flags["content.remix"] && <Link href="/content/video/remix" className="card flex items-center justify-between gap-3 p-4 hover:bg-stone-2" data-testid="tile-remix">
          <span><span className="block font-bold">{t("content.studio.remix")}</span><span className="block text-sm text-muted">{t("content.studio.remixText")}</span></span>
          <span className="btn-ghost shrink-0">{t("content.common.otkryt")}</span>
        </Link>}
      </div>
      <p className="text-sm text-muted">{t("content.studio.fotoVideoIGolosovye")}{ai ? t("content.studio.iiSoberetPostI") : v2 ? t("content.studio.postSoberetsyaPoShablonu") : t("content.studio.postSozdastsyaChernovikomTekst")}</p>
      <Studio
        aiReady={ai}
        v2={v2}
        languages={{ polar: brands.polar.defaultLanguages[0] ?? "lv", homestory: brands.homestory.defaultLanguages[0] ?? "lv" }}
        ideaLanguage={ideaLanguage} ideaBriefs={ideaBriefs}
        carousel={carousel}
        slot={at || format ? { at, format } : null}
        initialPreset={preset}
        defaultBusiness={linkBiz ?? (scope === "homestory" ? "homestory" : "polar")}
        businessFixed={Boolean(linkBiz) || scope !== "all"}
        formatChosen={Boolean(sp.format || preset)}
        fresh={sp.new === "1"}
        initialSelected={prop ? prop.assetIds : fromPool ? [fromPool.a.id] : homeAssets}
        initialBrief={prop ? prop.note : again ? again.brief : fromPool?.m.note ?? (handoff && sp.brief ? sp.brief.slice(0, 4000) : ideaBrief)}
        initialLanguage={homeLang} handoff={handoff}
        proposal={prop ? { id: prop.id, postId: prop.postId, count: prop.assetIds.length } : null}
        assets={assets.map((a) => ({ id: a.id, business: a.business, kind: a.kind as MediaKind, key: a.storageKey, thumb: a.thumb, src: a.src, description: a.description, transcript: a.transcript, durationSec: a.durationSec, source: a.source, createdAt: a.createdAt.toISOString(), capturedAt: a.capturedAt?.toISOString() ?? null }))}
        ideas={ideas.map((i) => ({ id: i.id, title: i.title, format: i.format, hook: i.hook, cta: i.cta, pillar: i.pillar, business: i.business }))}
        initialIdea={idea ? { id: idea.id, title: idea.title, format: format ?? idea.format, hook: idea.hook, cta: idea.cta, pillar: idea.pillar, business: idea.business } : null}
      />
      {flags["content.ad_drafts"] && adBiz.length > 0 && (
        <AdDraftPanel posts={adPosts.map((p) => ({ id: p.id, business: p.business, title: (p.brief || p.caption || t("content.studio.bezTeksta")).slice(0, 60) }))}
          drafts={adDrafts.map((d) => ({ id: d.id, business: d.business, platform: d.platform, headline: d.headline, primaryText: d.primaryText, cta: d.cta, landingUrl: d.landingUrl, campaignName: d.campaignName, status: d.status, lint: d.lint as never }))} />
      )}
    </div>
  );
}
