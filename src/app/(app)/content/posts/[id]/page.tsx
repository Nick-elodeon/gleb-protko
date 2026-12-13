import type { MediaKind } from "@/lib/db/schema";
import { clipName, namedPostTitle } from "@/lib/content/post-title";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import Link from "next/link";
import { addDays, differenceInCalendarDays, startOfWeek } from "date-fns";
import { formatInTimeZone, toZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { aiReady } from "@/lib/ai";
import { t as tl } from "@/i18n";
import { env } from "@/lib/env";
import { getAssets, getAsset } from "@/lib/assets";
import { templatesFor } from "@/templates";
import { FormatBadge, StatusBadge } from "@/components/ui";
import { StatusPill } from "@/components/ui/status-pill";
import { reelNeedsMontage } from "@/lib/content/reel-state";
import { PostEditor } from "./editor";
import { nextSlot } from "@/lib/posts";
import { defaultChannels } from "@/lib/content/publish/deliveries";
import { CarouselPanel } from "./carousel-panel";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { returnLabel, safeReturnTo } from "@/lib/ui/return-to";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { canOpenPost } from "@/lib/content/post-access";
import { chipOf } from "@/lib/content/publish/queue-view";
import { DeliveryChip } from "@/components/content/delivery-actions";
import { RetryPost } from "@/components/content/retry-post";
import { IdeaScoreBars } from "@/components/content/ie/idea-score-bars";
import { IdeaAnalyseButton } from "@/components/content/ie/idea-analyse-button";
import { parseIdeaEngineMeta } from "@/lib/content/ie/schema";
import { LintPanel } from "@/components/content/lint-panel";
import { lintPost } from "@/lib/marketing/creative/post-lint";
import { ackKey } from "@/lib/marketing/creative/lint";
import { realiseState } from "@/lib/content/d/realise";
import { realiseStageKey } from "@/lib/content/d/realise-pure";
import { postBuildPhase } from "@/lib/content/post-progress";
import { PreparingPost } from "@/components/content/preparing-post";

export const dynamic = "force-dynamic";

export default async function PostPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ returnTo?: string | string[] }> }) {
  const { id } = await params;
  // «Назад» ведёт туда, откуда открыли карточку (библиотека с её фильтрами, очередь, главная); без returnTo — как раньше.
  const returnTo = safeReturnTo((await searchParams)?.returnTo);
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  if (!post) notFound();
  // a post of a business the person cannot open does not exist for them (the editor page asks the same)
  if (!canOpenPost(await getSession(), post)) notFound();
  // stage 2: the series this post is one of (↻; each post of it stays its own post)
  const [series] = post.seriesId ? await db().select().from(schema.postSeries).where(eq(schema.postSeries.id, post.seriesId)) : [];
  const [outputs, sources, events, cover] = await Promise.all([
    getAssets(post.outputAssetIds),
    getAssets(post.sourceAssetIds),
    db().select().from(schema.postEvents).where(eq(schema.postEvents.postId, id)).orderBy(desc(schema.postEvents.createdAt)).limit(30),
    post.coverAssetId ? getAsset(post.coverAssetId) : Promise.resolve(null),
  ]);
  const tz = env().TZ_BUSINESS;
  const session = await getSession();
  const flags = await loadFeatureFlags();
  // The same rule as the «approve» branch of the API: publishing is a decision, nobody approves their own request.
  const canApprove = can(session, "approval.decide", { type: "post", business: post.business, authorId: session?.role === "owner" ? null : post.createdBy });
  const planOn = flags["content.plan"] === true;
  const carouselMode = (post.format === "carousel" || post.format === "post" || post.format === "story") && Boolean(post.preset) && flags["content.carousel"];
  const backWeek = post.scheduledAt ? differenceInCalendarDays(startOfWeek(toZonedTime(post.scheduledAt, tz), { weekStartsOn: 1 }), startOfWeek(toZonedTime(new Date(), tz), { weekStartsOn: 1 })) / 7 : 0;
  const fallbackBack = post.scheduledAt || !planOn
    ? { href: `/content/plan?view=calendar${backWeek ? `&w=${backWeek}` : ""}`, label: tl("content.postPage.kalendar") }
    : { href: "/content/plan", label: tl("content.postPage.plan") };
  const back = returnTo ? { href: returnTo, label: returnLabel(returnTo) } : fallbackBack;
  const chips = (await db().select().from(schema.publicationDeliveries).where(eq(schema.publicationDeliveries.postId, id)).orderBy(schema.publicationDeliveries.createdAt))
    .filter((d) => d.status !== "cancelled").map(chipOf);
  const lint = await lintPost(post);
  const lintItems = lint.findings.map((f) => ({ code: f.code, level: f.level, term: f.term, message: f.message, hint: f.hint, acked: lint.acks.some((a) => ackKey(a.ruleCode, a.term) === ackKey(f.code, f.term)) }));
  const tpl = templatesFor(post.format).map((t) => ({ id: t.id, title: t.title, photo: t.photo, fields: t.fields }));
  const insights = post.igMediaIds.length
    ? await db().select().from(schema.mediaInsights).where(eq(schema.mediaInsights.postId, id))
    : [];

  // E2 (sa-gap): the forecast of the plan idea the post came from (three scores and their basis)
  const [ideaRow] = post.ideaId ? await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.id, post.ideaId)).limit(1) : [];
  const forecast = ideaRow ? parseIdeaEngineMeta(ideaRow.details) : null;
  const forecastIdea = ideaRow?.title?.slice(0, 80) ?? "";
  // one helper for the post page, Queue and calendar (post-title.ts): idea title → brief topic without «Тема:» / «Крючок (…):» → caption
  const named = namedPostTitle({ ideaTitle: ideaRow?.title, brief: post.brief, caption: post.caption });
  // a Reels post with its montage project (made by «Реализовать» or linked in the editor): the montage opens from here (it was a dead end)
  const [montage] = post.format === "reel" ? await db().select({ id: schema.videoProjects.id, exportedAt: schema.videoProjects.exportedAt }).from(schema.videoProjects).where(eq(schema.videoProjects.postId, post.id)).orderBy(desc(schema.videoProjects.updatedAt)).limit(1) : [];
  // redesign 13.12: while the post is still being made («Сделать пост» from the plan: a Reels montage runs, or the text is written)
  // the page says «Готовлю пост… <шаг>» and refreshes itself — never an empty «Черновик» with «Сначала добавьте фото».
  // A carousel shows its own creation screen (CarouselPanel), so only the other formats are covered here.
  const realise = ideaRow && !carouselMode && !["published", "publishing"].includes(post.status) ? await realiseState(ideaRow).catch(() => null) : null;
  const preparing: { step: string; percent: number | null } | null = realise?.status === "working" && realise.postId === post.id
    ? { step: tl(realiseStageKey(realise)), percent: realise.progress != null ? realise.progress * 100 : null }
    : post.status === "generating" && !carouselMode && Date.now() - post.updatedAt.getTime() <= (post.format === "reel" ? 15 : 5) * 60_000
      ? (() => { const ph = postBuildPhase(events); return { step: ph.phase === "text" ? (post.format === "reel" ? tl("content.wp3.phaseReelText") : tl("content.wp3.phaseText")) : (post.format === "reel" ? tl("content.wp3.phaseReelBuild") : tl("content.wp3.phaseBuild")), percent: ph.percent }; })()
      : null;
  // «Когда выпустить?» stands on the brand's nearest free time (the same rule as «В ближайшее свободное время») and names the real channels
  const live = ["approved", "scheduled", "publishing", "published"].includes(post.status);
  const slotAt = live ? null : await nextSlot(post.format, new Date(), post.business).then((d) => d.toISOString()).catch(() => null);
  const channels = await defaultChannels(post).catch(() => ["instagram"]);
  const packageReady = ["ready", "approved", "scheduled", "failed", "published"].includes(post.status);
  const postTitle = named ? clipName(named) : ({ story: tl("content.wp3.titleStory"), post: tl("content.wp3.titlePost"), carousel: tl("content.wp3.titleCarousel"), reel: tl("content.wp3.titleReel") })[post.format];
  return (
    <div className="space-y-5">
      <Link href={back.href} className="inline-block text-sm font-bold text-primary" data-testid="back-link">← {back.label}</Link>
      <header className="flex flex-wrap items-center gap-2">
        {/* audit 09.12 P2-1: the page says what it is — this post's name (its idea or the first line of the request), not «Студия» */}
        <h1 className="h1 mr-2 min-w-0 max-w-full truncate" title={postTitle} data-testid="post-title">{postTitle}</h1>
        <FormatBadge format={post.format} />
        {/* one status word: a carousel shows its own status in its header (round 2: «Готов» + «На проверке» side by side) */}
        {preparing ? <StatusPill tone="waiting" dot={false}>{tl("content.postPage.preparingPill")}</StatusPill> : post.format === "reel" && reelNeedsMontage(post) ? <StatusPill tone="waiting" dot={false}>{tl("content.reelState.title")}</StatusPill> : carouselMode ? null : <StatusBadge status={post.status} />}
        {post.scheduledAt && ["scheduled", "approved"].includes(post.status) && (
          <span className="text-sm text-muted">· {formatInTimeZone(post.scheduledAt, tz, "dd.MM HH:mm")}</span>
        )}
        {post.igPermalink && <a href={post.igPermalink} target="_blank" rel="noreferrer" className="text-sm font-bold text-primary">Открыть в Instagram ↗</a>}
      </header>
      {montage && (
        <div className="card flex flex-wrap items-center gap-3 p-4" data-testid="post-montage">
          <p className="min-w-0 flex-1 text-sm">{montage.exportedAt ? tl("content.realise.post.montageExported") : tl("content.realise.post.montageDraft")}</p>
          <Link href={`/content/video/${montage.id}`} className="btn-primary min-h-[44px] px-4">{tl("content.realise.openMontage")}</Link>
        </div>
      )}
      <LintPanel postId={post.id} items={lintItems} music={post.music} isVideo={post.format === "reel"} canAck={session?.role === "owner" && post.business === "polar"} locked={["publishing", "published"].includes(post.status)} />
      {forecast && (
        <details className="card p-4" data-testid="post-forecast">
          <summary className="cursor-pointer text-sm font-semibold">Прогноз идеи из плана{forecastIdea ? ` · ${forecastIdea}` : ""}</summary>
          <div className="mt-3 max-w-md"><IdeaScoreBars ie={forecast} /></div>
          <p className="mt-2 text-xs text-muted">Оценка из плана: тренды, свои посты, разбор.</p>
        </details>
      )}
      {!forecast && post.ideaId && ideaRow && can(session, "content.write", { business: post.business }) && (
        <div className="card flex flex-wrap items-center gap-3 p-4" data-testid="post-forecast-none">
          <p className="min-w-0 flex-1 text-sm text-muted">{tl("content.ieAnalyse.postNone")}</p>
          <IdeaAnalyseButton ideaId={post.ideaId} />
        </div>
      )}
      {post.status === "failed" && can(session, "content.write", { business: post.business }) && (
        <RetryPost postId={post.id} carousel={carouselMode} aiReady={await aiReady()} reason={post.error} />
      )}
      {chips.length > 0 && (
        <section aria-label="Публикации по сетям" className="card space-y-2 p-4">
          <h2 className="h2">Публикации по сетям</h2>
          <div className="grid gap-2 sm:grid-cols-2">{chips.map((c) => <DeliveryChip key={c.id} chip={c} canWrite={can(session, "content.write", {})} canResolve={can(session, "content.publish", {})} />)}</div>
        </section>
      )}
      {preparing && realise?.status === "working" ? <PreparingPost step={preparing.step} percent={preparing.percent} /> : carouselMode ? (
        <CarouselPanel postId={post.id} back={back} title={postTitle} slotAt={slotAt} packageReady={packageReady} canSetDesign={session?.role === "owner" || session?.role === "manager"} canApprove={canApprove} scheduledAt={post.scheduledAt?.toISOString() ?? null} editor={Boolean(flags["content.editor"]) && can(session, "content.write", { business: post.business })} aiReady={await aiReady()} files={Object.fromEntries(outputs.map((a) => [a.id, a.storageKey]))} />
      ) : (
      <PostEditor
        post={{
          id: post.id, business: post.business, format: post.format, status: post.status, updatedAt: post.updatedAt.toISOString(), language: post.language, caption: post.caption, hashtags: post.hashtags,
          frames: post.frames, brief: post.brief, pillar: post.pillar, videoOptions: post.videoOptions,
        }}
        outputs={outputs.map((a) => ({ id: a.id, kind: a.kind as MediaKind, key: a.storageKey }))}
        cover={cover ? cover.storageKey : null}
        coverId={post.coverAssetId}
        coverOptions={(await getAssets((post.videoOptions?.coverOptions ?? []).map((o) => o.assetId))).map((a) => ({ id: a.id, key: a.storageKey, why: post.videoOptions?.coverOptions?.find((o) => o.assetId === a.id)?.why ?? "" }))}
        sources={sources.map((a) => ({ id: a.id, kind: a.kind as MediaKind, key: a.storageKey }))}
        templates={tpl}
        events={events.map((e) => ({ id: e.id, type: e.type, message: e.message, actor: e.actor, at: formatInTimeZone(e.createdAt, tz, "dd.MM HH:mm") }))}
        scheduledAt={post.scheduledAt?.toISOString() ?? null}
        series={series ? { id: series.id, mode: series.mode, freq: series.freq, interval: series.interval, byWeekday: series.byWeekday, time: series.time } : null}
        storySticker={post.storySticker ?? null}
        slotAt={slotAt} channels={channels} packageReady={packageReady}
        canApprove={canApprove}
        backHref={back.href}
        aiReady={await aiReady()}
        stuck={post.status === "generating" && Date.now() - post.updatedAt.getTime() > (post.format === "reel" ? 15 : 5) * 60_000}
        insights={insights.map((i) => ({ views: i.views, reach: i.reach, saves: i.saves, shares: i.shares, likes: i.likes, comments: i.comments }))}
      />
      )}
    </div>
  );
}
