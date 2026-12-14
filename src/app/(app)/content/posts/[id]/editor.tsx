"use client";
import { captionsOnlyHref } from "@/lib/video-editor/speech-source";
import { mediaUrl } from "@/lib/files/media-url";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { NotConnected } from "@/components/ui/not-connected";
import { ConfirmDialog } from "@/components/ui/confirm";
import { fmtWhen } from "@/components/content/post-when";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { MetaAudioPicker, type PickedAudio } from "@/components/content/meta-audio-picker";
import { t as tl } from "@/i18n";
import { postBuildPhase } from "@/lib/content/post-progress";
import { SlidePhotoPicker } from "@/components/content/carousel/slide-photo-picker";
import { PublishWhenDialog } from "@/components/content/series/publish-when-dialog";
import { planSpec, stickerOf } from "@/components/content/series/when-picker";
import { seriesLabel } from "@/components/content/series/series-text";

type Field = { key: string; label: string; max: number; required?: boolean; multiline?: boolean };
type Tpl = { id: string; title: string; photo: "required" | "optional" | "none"; fields: Field[] };
type Frame = { template: string; assetId?: string | null; fields: Record<string, string> };
type Media = { id: string; kind: "image" | "video" | "audio"; key: string };
type VO = { removeSilence: boolean; maxDurationSec: number; captions: boolean; endCard: boolean; coverTitle?: string; metaAudio?: PickedAudio; needsMontage?: boolean } | null;

const EVENT_TEXT: Record<string, string> = {
  get created() { return tl("content.editor.sozdan"); }, get generated() { return tl("content.editor.iiNapisal"); }, get regenerated() { return tl("content.editor.iiPeredelal"); }, get rendered() { return tl("content.editor.otrenderen"); }, get preview_sent() { return tl("content.editor.prevyuVTelegram"); },
  get approved() { return tl("content.editor.odobrenKPublikacii"); }, get scheduled() { return tl("content.common.zaplanirovan"); }, get rejected() { return tl("content.editor.otklonen"); }, get published() { return tl("content.common.opublikovan"); }, get publish_error() { return tl("content.editor.oshibkaPublikacii"); },
  get error() { return tl("content.common.oshibka"); }, get edited() { return tl("content.editor.izmenenVruchnuyu"); }, get edit_requested() { return tl("content.editor.zaproshenyPravki"); }, get skip_publish() { return tl("content.editor.publikaciyaPropuschena"); },
};

export function PostEditor(props: {
  post: { id: string; business: "polar" | "homestory"; format: "story" | "post" | "carousel" | "reel"; status: string; updatedAt: string; language: string; caption: string; hashtags: string[]; frames: Frame[]; brief: string; pillar: string | null; videoOptions: VO };
  outputs: Media[]; cover: string | null; sources: Media[]; templates: Tpl[];
  /** Reels: the cover variants (2–3) and which one is the cover now */
  coverId?: string | null; coverOptions?: { id: string; key: string; why: string }[];
  events: { id: string; type: string; message: string; actor: string; at: string }[];
  insights: { views: number; reach: number; saves: number; shares: number; likes: number; comments: number }[];
  scheduledAt?: string | null; stuck?: boolean; aiReady?: boolean; canApprove?: boolean;
  /** where «Удалить пост» returns to: the page the post was opened from (library with its filters, calendar…) */
  backHref?: string;
  /** Stage 2: the series this post is one of, and the sticker of a story (a Telegram reminder instead of the API). */
  series?: { id: string; mode: "rule" | "dates"; freq: "weekly" | "daily" | "weekdays" | null; interval: number; byWeekday: number[]; time: string } | null;
  storySticker?: { link?: string; note?: string } | null;
  /** The brand's nearest free time (the default of «Когда выпустить?») and where the post goes (the line «Пост выйдет сам в …»). */
  slotAt?: string | null; channels?: string[];
  /** «Скачать пакет для ручной публикации» in «⋯» (a post with a finished render). */
  packageReady?: boolean;
}) {
  const { post } = props;
  const router = useRouter();
  const [frames, setFrames] = useState<Frame[]>(post.frames);
  // «Фото из материалов» for one frame (owner 13.12: stories like carousels): the frame index, and the thumbs of photos picked there
  const [photoFor, setPhotoFor] = useState<number | null>(null);
  const [pickedThumbs, setPickedThumbs] = useState<Record<string, string>>({});
  const [caption, setCaption] = useState(post.caption);
  const [tags, setTags] = useState(post.hashtags.join(" "));
  const [vo, setVo] = useState<VO>(post.videoOptions);
  const [instruction, setInstruction] = useState("");
  const canApprove = props.canApprove !== false;
  const [when, setWhen] = useState<string | null>(post.status === "published" ? null : props.scheduledAt ?? null);
  useEffect(() => { setWhen(post.status === "published" ? null : props.scheduledAt ?? null); }, [props.scheduledAt, post.status]);
  const [nowOpen, setNowOpen] = useState(false);
  // redesign 13.12: «Одобрить и запланировать» opens «Когда выпустить?» (the time, or the nearest free time); «Выложить сейчас» lives in «⋯»
  const [schedOpen, setSchedOpen] = useState(false);
  const toast = useToast();
  const [delOpen, setDelOpen] = useState(false);
  // «Не публиковать» takes the post off the schedule: it asks first (incident 14.12: no one-click destructive steps in «Контент»)
  const [rejectOpen, setRejectOpen] = useState(false);
  const [pubOpen, setPubOpen] = useState(false);
  const [pubUrl, setPubUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const [redoAsk, setRedoAsk] = useState(false);

  const working = ["generating", "publishing"].includes(post.status) && !props.stuck;
  // a machine-made Reels that is still the trimmed source footage: not «Готов», not publishable until the montage export is attached
  const needsMontage = post.format === "reel" && vo?.needsMontage === true;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [working, router]);
  const dirtyFrames = JSON.stringify(frames) !== JSON.stringify(post.frames) || JSON.stringify(vo) !== JSON.stringify(post.videoOptions);
  const dirtyText = caption !== post.caption || tags !== post.hashtags.join(" ");
  // A background refresh must not wipe what the person is typing: take the server copy only when nothing is edited or the post really changed.
  const dirtyRef = useRef(false), syncedAt = useRef(post.updatedAt);
  dirtyRef.current = dirtyFrames || dirtyText;
  useEffect(() => {
    if (dirtyRef.current && syncedAt.current === post.updatedAt) return;
    syncedAt.current = post.updatedAt;
    setFrames(post.frames); setCaption(post.caption); setTags(post.hashtags.join(" ")); setVo(post.videoOptions);
  }, [post.frames, post.caption, post.hashtags, post.videoOptions, post.updatedAt]);
  const published = post.status === "published";
  const planned = ["approved", "scheduled"].includes(post.status);

  const [coverView, setCoverView] = useState<number | null>(null);
  async function call(label: string, method: string, body?: unknown, okText?: string) {
    if (busy) return null;
    setBusy(label); setMsg(null);
    try {
      const j = await api<Record<string, any>>(`/api/posts/${post.id}`, { method, body });
      if (okText) setMsg({ ok: true, text: okText });
      router.refresh();
      return j;
    } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); return null; } finally { setBusy(null); }
  }

  /** true — the server took the changes. */
  async function save(): Promise<boolean> {
    const wasPlanned = ["approved", "scheduled"].includes(post.status);
    const j = await call("save", "PATCH", {
      ...(dirtyFrames ? { frames, ...(vo ? { videoOptions: vo } : {}) } : {}),
      caption, hashtags: tags.split(/\s+/).filter(Boolean).map((t) => (t.startsWith("#") ? t : `#${t}`)),
    }, dirtyFrames ? tl("content.editor.sohranenoPererisovyvayu") : wasPlanned ? tl("content.editor.sohranenoPostSnyat") : tl("content.common.sohraneno"));
    return !!j;
  }

  /** true — the server took the approval. */
  async function approve(w: string, channels?: string[], format?: "feed" | "story"): Promise<boolean> {
    if (post.status === "generating") { setMsg({ ok: false, text: tl("content.editor.snachalaDozhdites") }); return false; }
    if (dirtyFrames || dirtyText) {
      if (!(await save())) return false; // the text did not save: do not approve the old one
      if (dirtyFrames) { setMsg({ ok: false, text: tl("content.editor.snachalaDozhdites") }); return false; } // the picture is being redrawn
    }
    // A post that is already planned: take it off the schedule first, then plan it again (new time or «now»).
    if (planned && !(await call("unschedule", "POST", { action: "unschedule" }))) return false;
    const j = await call("approve", "POST", { action: "approve", when: w, ...(channels?.length ? { channels } : {}), ...(format ? { format } : {}) });
    if (!j) return false;
    setMsg({ ok: true, text: j.future ? tl("content.editor.zaplanirovanoNa", { dateStyle: new Date(j.at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) }) : tl("content.editor.publikuyu") });
    return true;
  }

  async function redo() {
    const j = await call("regen", "POST", { action: "regenerate", instruction: instruction.trim() }, post.format === "reel" ? undefined : tl("content.editor.peredelyvayu"));
    if (j?.montage) { setMsg({ ok: true, text: String(j.message ?? "") }); router.push(String(j.montage)); }
    else if (j && post.format === "reel") setMsg({ ok: true, text: tl("content.wp3.reelRedoStarted") });
    if (j) setInstruction("");
  }

  const images = props.outputs;
  // round 3: a post card of «Сегодня» / «Ждут меня» opens the post with `?approve=1`: THIS «Когда выпустить?» window, the one way to approve
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("approve") !== "1") return;
    if (canApprove && !planned && !published && !working && images.length > 0 && !needsMontage) setSchedOpen(true);
    try { const url = new URL(window.location.href); url.searchParams.delete("approve"); window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`); } catch { /* only the address */ }
    // once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // «⋯»: everything that is not the main step of the post (redesign 13.12)
  const files = props.outputs.length ? props.outputs : props.sources.filter((m) => m.kind !== "audio");
  const moreItems: MoreItem[] = [
    ...(canApprove && !published ? [{ key: "now", label: tl("content.editor.opublikovatSeychas"), onClick: () => setNowOpen(true), disabled: !!busy || working || !images.length || needsMontage }] : []),
    ...(!published ? [{ key: "tg", label: tl("content.editor.pokazatVTelegram"), onClick: () => void call("tg", "POST", { action: "send_preview" }, tl("content.editor.otpravlenoVTelegram")) }] : []),
    ...files.map((m, i) => ({ key: `f${m.id}`, label: `${tl("content.editor.download")}: ${m.kind === "video" ? tl("content.editor.video") : tl("content.editor.kadr2")} ${i + 1}`, href: mediaUrl(m, "original") })),
    ...(props.packageReady ? [{ key: "package", label: tl("content.postPage.package"), href: `/api/content/posts/${post.id}/package?download=1` }] : []),
    ...(!published && post.status !== "publishing" ? [{ key: "pub", label: tl("content.editor.uzheOpublikovan"), onClick: () => setPubOpen(true) }] : []),
    ...(!published && post.status !== "rejected" ? [{ key: "reject", label: tl("content.editor.nePublikovat"), onClick: () => setRejectOpen(true), danger: true }] : []),
    ...(!["publishing", "published", "scheduled"].includes(post.status) ? [{ key: "del", label: tl("content.editor.udalitPost"), onClick: () => setDelOpen(true), danger: true }] : []),
  ];

  const tplById = Object.fromEntries(props.templates.map((t) => [t.id, t]));
  const isStory = post.format === "story" || post.format === "reel";

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,420px)_1fr]">
      {/* ---------- preview */}
      <section className="space-y-3">
        <div className={clsx("relative mx-auto overflow-hidden rounded-[28px] border-[6px] border-ink bg-ink shadow-xl", isStory ? "aspect-[9/16] w-full max-w-[340px]" : "aspect-[4/5] w-full max-w-[400px]")}>
          {working && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-ink/85 text-center text-white">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/30 border-t-polar-ice" />
              {post.status === "publishing" ? <div className="text-sm font-bold">{tl("content.editor.publikuyuVInstagram")}</div> : (() => {
                // audit 09.12 P2-18: which step and how far, not one endless line
                const ph = postBuildPhase(props.events);
                const label = ph.phase === "text" ? (post.format === "reel" ? tl("content.wp3.phaseReelText") : tl("content.wp3.phaseText")) : (post.format === "reel" ? tl("content.wp3.phaseReelBuild") : tl("content.wp3.phaseBuild"));
                return (
                  <div className="w-full max-w-[220px] space-y-2 px-3" data-testid="post-phase">
                    <div className="text-sm font-bold">{tl("content.wp3.phaseLine", { step: ph.step, of: ph.of, label, pct: ph.percent })}</div>
                    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-white/20" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={ph.percent} aria-label={label}>
                      <span className="block h-full rounded-full bg-polar-ice transition-all" style={{ width: `${ph.percent}%` }} />
                    </span>
                    <div className="text-xs text-white/70">{tl("content.wp3.phaseLeave")}</div>
                  </div>
                );
              })()}
            </div>
          )}
          {images[active]?.kind === "image" && <img src={mediaUrl(images[active])} alt="" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} className="h-full w-full object-cover" />}
          {images[active]?.kind === "video" && <video key={images[active].key} src={mediaUrl(images[active])} controls playsInline className="h-full w-full bg-black object-contain" />}
          {!images.length && !working && <div className="flex h-full items-center justify-center p-6 text-center text-sm text-white/70">{tl("content.editor.prevyuPoyavitsyaPosleGeneracii")}</div>}
        </div>
        {images.length > 1 && (
          <div className="flex justify-center gap-1.5">
            {images.map((m, i) => (
              <button key={m.id} onClick={() => setActive(i)} aria-label={tl("content.editor.kadr", { i: i + 1 })}
                className={clsx("h-14 w-10 overflow-hidden rounded-md border-2", i === active ? "border-primary" : "border-transparent opacity-70")}>
                {m.kind === "image" ? <img src={mediaUrl(m, "thumb")} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center bg-ink text-white"><Icon name="reel" className="h-4 w-4" /></div>}
              </button>
            ))}
          </div>
        )}
        {(props.coverOptions?.length ?? 0) > 1 && (
          <div className="card space-y-2 p-3" data-testid="cover-options">
            <div className="text-sm font-bold">{tl("content.editor.coverPick")}</div>
            <div className="grid grid-cols-3 gap-2">
              {props.coverOptions!.map((o, i) => {
                const on = o.id === props.coverId;
                return (
                  <button key={o.id} type="button" disabled={!!busy || on} title={o.why || undefined} aria-pressed={on}
                    onClick={() => call("cover", "POST", { action: "pick_cover", assetId: o.id }, tl("content.editor.coverPicked"))}
                    className={clsx("relative overflow-hidden rounded-lg border-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2", on ? "border-primary" : "border-transparent hover:border-line")}>
                    <img src={`/api/files/${o.key}`} alt={tl("content.editor.coverVariant", { n: i + 1 })} className="aspect-[9/16] w-full object-cover" />
                    {on && <span className="absolute left-1 top-1 rounded bg-primary px-1.5 py-0.5 text-micro font-bold text-white">{tl("content.editor.coverChosen")}</span>}
                    <span role="button" tabIndex={0} aria-label={tl("content.editor.coverFull")} onClick={(e) => { e.stopPropagation(); setCoverView(i); }}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setCoverView(i); } }}
                      className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-micro font-bold text-white">⤢</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted">{tl("content.editor.coverHint")}</p>
          </div>
        )}
        {coverView !== null && props.coverOptions?.[coverView] && (() => {
          const list = props.coverOptions!, o = list[coverView];
          const go = (d: number) => setCoverView((v) => (v === null ? v : (v + d + list.length) % list.length));
          return (
            <div role="dialog" aria-modal="true" aria-label={tl("content.editor.coverVariant", { n: coverView + 1 })} tabIndex={-1} autoFocus
              onKeyDown={(e) => { if (e.key === "Escape") setCoverView(null); if (e.key === "ArrowRight") go(1); if (e.key === "ArrowLeft") go(-1); }}
              className="fixed inset-0 z-dialog flex flex-col items-center justify-center gap-3 bg-black/95 p-4 text-white" onClick={() => setCoverView(null)}>
              <img src={`/api/files/${o.key}`} alt={tl("content.editor.coverVariant", { n: coverView + 1 })} className="max-h-[80vh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
              <div className="flex flex-wrap items-center justify-center gap-2" onClick={(e) => e.stopPropagation()}>
                {list.length > 1 && <button type="button" className="btn-ghost min-h-[44px] !text-white" aria-label="←" onClick={() => go(-1)}>←</button>}
                <span className="text-sm">{coverView + 1} / {list.length}</span>
                {list.length > 1 && <button type="button" className="btn-ghost min-h-[44px] !text-white" aria-label="→" onClick={() => go(1)}>→</button>}
                <button type="button" className="btn-primary min-h-[44px]" disabled={!!busy || o.id === props.coverId}
                  onClick={() => { void call("cover", "POST", { action: "pick_cover", assetId: o.id }, tl("content.editor.coverPicked")); setCoverView(null); }}>
                  {o.id === props.coverId ? tl("content.editor.coverChosen") : tl("content.editor.coverMake")}
                </button>
                <button type="button" className="btn-ghost min-h-[44px] !text-white" onClick={() => setCoverView(null)}>{tl("content.editor.coverClose")}</button>
              </div>
            </div>
          );
        })()}
        {props.cover && !((props.coverOptions?.length ?? 0) > 1) && (
          <div className="flex items-center justify-center gap-3 text-xs text-muted">
            <img src={`/api/files/${props.cover}`} alt={tl("content.editor.oblozhka")} className="h-24 rounded-md" />{tl("content.editor.oblozhkaReels")}
          </div>
        )}
        {props.insights.length > 0 && (
          <div className="card grid grid-cols-3 gap-2 p-3 text-center text-xs">
            {[[tl("content.editor.prosmotry"), "views"], [tl("content.editor.ohvat"), "reach"], [tl("content.editor.sohr"), "saves"], [tl("content.editor.reposty"), "shares"], [tl("content.editor.layki"), "likes"], [tl("content.editor.komm"), "comments"]].map(([l, k]) => (
              <div key={k}><div className="num text-base">{props.insights.reduce((s, i) => s + (i as Record<string, number>)[k], 0)}</div><div className="text-muted">{l}</div></div>
            ))}
          </div>
        )}
      </section>

      {/* ---------- controls */}
      <section className="space-y-4">
        {!published && (
          <div className="card space-y-3 p-4">
            {needsMontage && (
              <div role="status" data-testid="needs-montage" className="space-y-2 rounded-xl border border-warn/30 bg-warn/[0.06] p-3 text-sm">
                <p className="font-semibold">{tl("content.reelState.title")}</p>
                <p className="text-muted">{tl("content.reelState.text")}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-primary" disabled={!!busy || working} data-testid="post-montage" onClick={async () => { const j = await call("montage", "POST", { action: "montage" }); if (j?.url) router.push(`${String(j.url)}${String(j.url).includes("?") ? "&" : "?"}auto=claude`); }}>{busy === "montage" ? tl("content.wp3.opening") : tl("content.wp3.montageFull")}</button>
                  {/* 08.12: the person may only want captions — no AI montage then (the editor makes the brand captions by itself) */}
                  <button type="button" className="btn-ghost border-2 border-ink font-semibold" disabled={!!busy || working} data-testid="post-captions-only" onClick={async () => { const j = await call("montage", "POST", { action: "montage" }); if (j?.url) router.push(captionsOnlyHref(String(j.url))); }}>{tl("montage.reel.captionsOnly")}</button>
                </div>
                {/* what each button does, before the click (invariant 4) */}
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted" data-testid="montage-choices">
                  <li>{tl("content.wp3.montageFullHint")}</li>
                  <li>{tl("content.wp3.captionsOnlyHint")}</li>
                </ul>
              </div>
            )}
            {planned && when && <p className="text-sm font-bold" data-testid="when-line">{tl("content.editor.vyydet", { when: fmtWhen(when) })}</p>}
            {canApprove ? (
              <div className="flex flex-wrap items-center gap-2">
                {/* ONE main action per state: a post not planned yet → «Одобрить и запланировать»; a planned one → change the time or take it off */}
                {/* unsaved text / slides: the one main step is to save them — approving now would approve the old text */}
                {!planned && (dirtyFrames || dirtyText) && <button disabled={!!busy} onClick={() => void save()} className="btn-primary" data-testid="post-save-edits">{tl("content.cw.saveEdits")}</button>}
                {!planned && !(dirtyFrames || dirtyText) && <button disabled={!!busy || working || !images.length || needsMontage} onClick={() => setSchedOpen(true)} className="btn-primary" data-testid="post-approve-plan">{tl("content.cw.publish")}</button>}
                {planned && <button disabled={!!busy || working} onClick={() => setSchedOpen(true)} className="btn-ghost" data-testid="post-change-time">{tl("content.editor.changeTime")}</button>}
                {planned && <button disabled={!!busy} onClick={() => call("unschedule", "POST", { action: "unschedule" }, tl("content.editor.snyatoSRaspisaniya"))} className="btn-ghost" data-testid="unschedule">{tl("content.editor.snyatSRaspisaniya")}</button>}
                <PostMore busy={!!busy} items={moreItems} />
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm" data-testid="needs-owner">{tl("content.editor.postZhdetResheniya")} <Link href="/decisions?kind=post.publish" className="font-bold text-primary">{tl("content.editor.resheniya")}</Link></p>
                <PostMore busy={!!busy} items={moreItems} />
              </div>
            )}
            {!planned && !working && post.status !== "generating" && props.scheduledAt && canApprove && <p className="text-xs text-muted" data-testid="planned-hint">{tl("content.editor.plannedHint", { when: fmtWhen(props.scheduledAt) })}</p>}
            {post.status === "generating" && !props.stuck && <p className="text-xs text-muted">{tl("content.editor.snachalaDozhdites")}</p>}
            {!images.length && !working && <p className="text-xs text-muted">{tl("content.editor.publikovatPokaNechegoU")}</p>}
            {needsMontage && canApprove && <p className="text-xs text-muted" data-testid="publish-after-montage">{tl("content.wp3.publishAfterMontage")}</p>}
            {post.format === "story" && !props.storySticker && <p className="text-xs text-muted">{tl("content.editor.oprosSsylkuIMuzyku")}</p>}
            {msg && <p role="status" className={clsx("text-sm font-bold", msg.ok ? "text-ok-text" : "text-bad-text")}>{msg.text}</p>}
          </div>
        )}

        {props.stuck && (
          <div className="space-y-2">
            {props.aiReady ? (
              <div role="status" className="rounded-xl border border-warn/30 bg-warn/[0.06] p-4 text-sm">
                <p className="font-semibold">{tl("content.editor.stuckTitle")}</p>
                <p className="mt-1 text-muted">{tl("content.editor.stuckText")}</p>
              </div>
            ) : (
              <NotConnected what={tl("content.common.ii")} manualAction={tl("content.editor.ostanoviteZadanieIZapolnite")} href="/settings#integrations" hrefLabel={tl("content.editor.chtoPodklyuchit")} />
            )}
            <div className="flex flex-wrap gap-2">
              {props.aiReady && <button type="button" disabled={!!busy} onClick={() => call("regen", "POST", { action: "regenerate", instruction: "" }, tl("content.editor.stuckRestarted"))} className="btn-primary">{tl("content.editor.stuckRestart")}</button>}
              <button type="button" disabled={!!busy} onClick={() => call("draft", "POST", { action: "to_draft" }, tl("content.editor.generaciyaOstanovlenaMozhnoPravit"))} className={props.aiReady ? "btn-ghost" : "btn-primary"}>{tl("content.editor.pravitVruchnuyu")}</button>
            </div>
          </div>
        )}
        {!props.aiReady && !props.stuck && post.status === "draft" && <NotConnected what={tl("content.common.ii")} manualAction={tl("content.editor.vpishitePodpisITeksty")} />}

        <div className="card space-y-3 p-4">
          <div className="h2">{tl("content.editor.poprositIiPeredelat")}</div>
          {!props.aiReady && <p className="text-xs text-muted">{tl("content.editor.iiNePodklyuchenPeredelka")}</p>}
          <div className="flex gap-2">
            <input value={instruction} onChange={(e) => setInstruction(e.target.value)} className="input" placeholder={tl("content.editor.korocheBolsheProSaunu")} aria-label={tl("content.editor.poprositIiPeredelat")} />
            {/* audit 09.12 P1-11: an empty request does nothing; unsaved hand edits are asked about first, never silently rewritten */}
            <button disabled={!!busy || working || !props.aiReady || !instruction.trim()} onClick={() => (dirtyFrames || dirtyText ? setRedoAsk(true) : void redo())} className="btn-ghost shrink-0" data-testid="redo">{tl("content.editor.peredelat")}</button>
          </div>
          {!instruction.trim() && props.aiReady && <p className="text-xs text-muted">{tl("content.wp3.redoNeedsText")}</p>}
          {post.format === "reel" && <p className="text-xs text-muted">{tl("content.wp3.reelRedoScope")}</p>}
        </div>

        {post.format !== "story" && (
          <div className="card space-y-3 p-4">
            <div className="flex items-center justify-between"><div className="h2">{tl("content.editor.podpis")}</div><span className={clsx("num text-xs", caption.length >= 2100 ? "font-bold text-bad-text" : "text-muted")}>{caption.length}/2200</span></div>
            <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={8} maxLength={2200} className="input resize-y" />
            <div><label className="label">{tl("content.editor.heshtegi")}</label><input value={tags} onChange={(e) => setTags(e.target.value)} className="input" /></div>
          </div>
        )}

        {/* P2-3: one way into the montage at a time — while «Нужен монтаж» is shown, its two buttons are the way */}
        {post.format === "reel" && vo && !needsMontage && (
          <div className="card grid gap-3 p-4 sm:grid-cols-2" data-testid="montage-card">
            <div className="flex items-center justify-between gap-2 sm:col-span-2">
              <div className="h2">{tl("content.editor.montazh")}</div>
              <button type="button" className="btn-primary px-3" disabled={!!busy} onClick={async () => { const j = await call("montage", "POST", { action: "montage" }); if (j?.url) router.push(String(j.url)); }}>{tl("content.wp3.montageOpen")}</button>
            </div>
            <p className="text-xs text-muted sm:col-span-2">{tl("content.wp3.montageVersions")}</p>
          </div>
        )}

        {post.format === "reel" && (
          <MetaAudioPicker business={post.business} value={vo?.metaAudio ?? null} disabled={["publishing", "published"].includes(post.status)} busy={busy === "audio"}
            onChange={(v) => call("audio", "PATCH", { metaAudio: v }, v ? "Музыка выбрана. Пост нужно одобрить заново." : "Музыка убрана.")} />
        )}

        <div className="space-y-3">
          {frames.map((f, i) => {
            if (f.template === "reel_endcard") return null; // no end cards (owner's rule)
            const t = tplById[f.template];
            return (
              <div key={i} className="card space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="chip bg-stone-2 text-ink">{tl("content.editor.kadr", { i: i + 1 })}</span>
                  <select value={f.template} onChange={(e) => setFrames(frames.map((x, j) => (j === i ? { ...x, template: e.target.value } : x)))} className="input w-auto py-1.5">
                    {props.templates.map((tp) => <option key={tp.id} value={tp.id}>{tp.title}</option>)}
                  </select>
                  {frames.length > 1 && <button onClick={() => setFrames(frames.filter((_, j) => j !== i))} className="ml-auto text-xs font-bold text-bad-text">{tl("content.editor.udalitKadr")}</button>}
                </div>
                {t && t.photo !== "none" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {t.photo === "optional" && (
                      <button onClick={() => setFrames(frames.map((x, j) => (j === i ? { ...x, assetId: null } : x)))} className={clsx("h-14 w-11 rounded-md border-2 text-micro font-bold", !f.assetId ? "border-primary" : "border-line")}>{tl("content.editor.bezFoto")}</button>
                    )}
                    {props.sources.filter((s) => s.kind !== "audio").map((s) => (
                      <button key={s.id} onClick={() => setFrames(frames.map((x, j) => (j === i ? { ...x, assetId: s.id } : x)))}
                        className={clsx("h-14 w-11 overflow-hidden rounded-md border-2", f.assetId === s.id ? "border-primary" : "border-transparent")}>
                        {s.kind === "image" ? <img src={mediaUrl(s, "thumb")} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center bg-ink text-white"><Icon name="reel" className="h-4 w-4" /></div>}
                      </button>
                    ))}
                    {f.assetId && !props.sources.some((s) => s.id === f.assetId) && (
                      <span className="h-14 w-11 overflow-hidden rounded-md border-2 border-primary bg-stone-2" aria-hidden>
                        {pickedThumbs[f.assetId] && /* eslint-disable-next-line @next/next/no-img-element */ <img src={pickedThumbs[f.assetId]} alt="" className="h-full w-full object-cover" />}
                      </span>
                    )}
                    {!published && <button type="button" className="btn-ghost min-h-[44px] px-3 text-sm" onClick={() => setPhotoFor(i)} data-testid={`frame-photo-${i}`}>{tl("content.slidePhoto.frameButton")}</button>}
                  </div>
                )}
                {t?.fields.map((fd) => {
                  const v = f.fields[fd.key] ?? "";
                  const set = (val: string) => setFrames(frames.map((x, j) => (j === i ? { ...x, fields: { ...x.fields, [fd.key]: val } } : x)));
                  return (
                    <div key={fd.key}>
                      <div className="flex justify-between"><label className="label">{fd.label}{fd.required && " *"}</label><span className={clsx("num text-micro", v.length > fd.max ? "font-bold text-bad-text" : "text-muted")}>{v.length}/{fd.max}</span></div>
                      {fd.multiline || fd.max > 100
                        ? <textarea value={v} onChange={(e) => set(e.target.value)} rows={fd.multiline ? 3 : 2} className="input resize-y" />
                        : <input value={v} onChange={(e) => set(e.target.value)} className="input" />}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {post.format !== "reel" && frames.length < (post.format === "post" ? 1 : 10) && props.templates[0] && (
            <button onClick={() => setFrames([...frames, { template: props.templates[props.templates.length > 1 ? 1 : 0].id, assetId: null, fields: {} }])} className="btn-ghost w-full">{tl("content.editor.dobavitKadr")}</button>
          )}
        </div>

        {(dirtyFrames || dirtyText) && !published && (
          <div className="sticky bottom-20 z-20 flex items-center justify-between rounded-xl bg-ink px-4 py-3 text-white shadow-lg md:bottom-4">
            <span className="text-sm">{tl("content.editor.estNesohranennyeIzmeneniya")}{dirtyFrames ? tl("content.editor.maketPererisuetsya") : ""}</span>
            <button disabled={!!busy} onClick={save} className="rounded-[10px] bg-polar-ice px-4 py-2 text-sm font-bold text-ink">{tl("content.common.sohranit")}</button>
          </div>
        )}

        {published && (props.outputs.length > 0 || props.sources.length > 0) && (
          <div className="flex flex-wrap items-center gap-2"><PostMore busy={!!busy} items={moreItems} /></div>
        )}
        {post.status === "scheduled" && <p className="text-xs text-muted">{tl("content.editor.chtobyUdalitSnachalaSnimite")}</p>}
        {photoFor !== null && frames[photoFor] && (
          <SlidePhotoPicker postId={post.id} slideIndex={photoFor} aspect={post.format === "story" ? "9 / 16" : "4 / 5"} busy={false}
            title={tl("content.slidePhoto.frameTitle", { n: photoFor + 1 })}
            onPreview={() => {}} onClose={() => setPhotoFor(null)}
            onApply={(assetId, photo) => {
              const at = photoFor;
              setPickedThumbs((m) => ({ ...m, [assetId]: photo.thumb }));
              setFrames((fs) => fs.map((x, j) => (j === at ? { ...x, assetId } : x)));
              setPhotoFor(null);
              setMsg({ ok: true, text: tl("content.slidePhoto.frameSet") });
            }} />
        )}
        <ConfirmDialog open={redoAsk} onClose={() => setRedoAsk(false)} title={tl("content.wp3.redoAskTitle")}
          description={post.format === "reel" ? tl("content.wp3.redoAskReel") : tl("content.wp3.redoAskText")} confirmLabel={tl("content.wp3.redoAskSave")} cancelLabel={tl("content.common.otmena")} busy={!!busy}
          onConfirm={async () => { setRedoAsk(false); if (await save()) await redo(); }} />
        {/* round 7: the ONE «Когда выпустить?» window — the same as the carousel's (publish-when-dialog.tsx): «Куда опубликовать», the time
            (Один раз · Несколько дат · Повторять, the sticker of a story), the channels line, «Отмена» / «Одобрить и запланировать …» */}
        <PublishWhenDialog open={schedOpen} onClose={() => setSchedOpen(false)} postId={post.id} busy={!!busy} blocked={!images.length || working || needsMontage}
          planned={planned} scheduledAt={when} slotAt={props.slotAt ?? null} inSeries={!!props.series} seriesLine={props.series ? seriesLabel(props.series) : null}
          sticker={props.storySticker ?? null} error={schedOpen && msg && !msg.ok ? msg.text : null} testid="editor-plan"
          onPlan={async (plan, channels, fmt) => {
            if (dirtyFrames || dirtyText) { if (!(await save())) return; if (dirtyFrames) { setMsg({ ok: false, text: tl("content.editor.snachalaDozhdites") }); return; } }
            const story = post.format === "story";
            const want = story ? stickerOf(plan.sticker) : null;
            const spec = planSpec(plan);
            if (spec) {
              // «Несколько дат» / «Повторять»: this post is the first of a series, each date its own post, approved once here
              setBusy("series"); setMsg(null);
              try {
                const r = await api<{ created: number }>(`/api/posts/${post.id}/series`, { method: "POST", body: { action: "create", spec, approve: true, channels, format: fmt, ...(story ? { storySticker: want } : {}) } });
                setMsg({ ok: true, text: tl("series.done", { n: r.created }) }); setSchedOpen(false); router.refresh();
              } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); } finally { setBusy(null); }
              return;
            }
            if (story && JSON.stringify(want) !== JSON.stringify(props.storySticker ?? null)) {
              try { await api(`/api/posts/${post.id}`, { method: "PATCH", body: { storySticker: want } }); } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); return; }
            }
            if (await approve(plan.when!, channels, fmt)) setSchedOpen(false);
          }} />
        <ConfirmDialog open={rejectOpen} onClose={() => setRejectOpen(false)} danger focusCancel title={tl("content.editor.rejectAskTitle")} description={tl("content.editor.rejectAskText")}
          confirmLabel={tl("content.editor.nePublikovat")} cancelLabel={tl("content.common.otmena")} busy={busy === "reject"}
          onConfirm={async () => { await call("reject", "POST", { action: "reject" }, tl("content.editor.otkloneno")); setRejectOpen(false); }} />
        <ConfirmDialog open={nowOpen} onClose={() => setNowOpen(false)} title={tl("content.editor.opublikovatSeychas2")} description={tl("content.editor.postUydetVInstagramSrazu")} confirmLabel={tl("content.editor.opublikovat")} busy={!!busy}
          onConfirm={async () => { await approve("now"); setNowOpen(false); }} />
        <Dialog open={pubOpen} onClose={() => setPubOpen(false)} title={tl("content.editor.postOpublikovanVruchnuyu")} description={tl("content.editor.statusIzmenitsyaNaOpublikovan")}
          footer={<><button type="button" className="btn-ghost" onClick={() => setPubOpen(false)}>{tl("content.common.otmena")}</button><button type="button" className="btn-primary" disabled={!!busy} onClick={async () => { const r = await call("pub", "POST", { action: "mark_published", url: pubUrl.trim() }, tl("content.editor.otmechenoOpublikovanVruchnuyu")); if (r) setPubOpen(false); }}>{tl("content.editor.daOpublikovan")}</button></>}>
          <label className="label" htmlFor="pub-url">{tl("content.editor.ssylkaNaPostPo")}</label>
          <input id="pub-url" className="input" inputMode="url" placeholder="https://www.instagram.com/p/..." value={pubUrl} onChange={(e) => setPubUrl(e.target.value)} data-autofocus />
          {msg && !msg.ok && <p role="alert" className="mt-2 text-sm font-semibold text-bad-text">{msg.text}</p>}
        </Dialog>
        <Dialog open={delOpen} onClose={() => setDelOpen(false)} title={tl("content.editor.udalitPost2")} description={tl("content.editor.postIEgoIstoriya")}
          footer={<><button type="button" className="btn-ghost" onClick={() => setDelOpen(false)}>{tl("content.editor.neUdalyat")}</button><button type="button" className="btn-danger" disabled={!!busy} onClick={async () => { setBusy("del"); try { await api(`/api/posts/${post.id}`, { method: "DELETE" }); toast.ok(tl("content.editor.postUdalen")); router.push(props.backHref ?? "/content/plan?view=calendar"); } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); setDelOpen(false); } finally { setBusy(null); } }}>{tl("content.common.udalit")}</button></>}>
          {null}
        </Dialog>

        <details className="card p-4">
          <summary className="cursor-pointer text-sm font-bold">{tl("content.editor.istoriyaIBrif")}</summary>
          {post.brief && <p className="mt-3 whitespace-pre-line rounded-lg bg-stone-2 p-3 text-sm">{post.brief}</p>}
          <ul className="mt-3 space-y-1.5 text-sm">
            {props.events.map((e) => (
              <li key={e.id} className="flex gap-3"><span className="num w-24 shrink-0 text-muted">{e.at}</span><span><b>{EVENT_TEXT[e.type] ?? e.type}</b>{e.message ? ` — ${e.message}` : ""} <span className="text-muted">· {e.actor}</span></span></li>
            ))}
          </ul>
        </details>
      </section>
    </div>
  );
}

type MoreItem = { key: string; label: string; onClick?: () => void; href?: string; disabled?: boolean; danger?: boolean };
/** «⋯» of the post: a small menu; closes on Escape, an outside click or a pick. */
function PostMore({ items, busy }: { items: MoreItem[]; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // round 2: near the bottom (the phone's bar, the «unsaved» bar) the menu opens upwards
    const r = root.current?.getBoundingClientRect();
    if (r) setUp(window.innerHeight - r.bottom < 380 && r.top > window.innerHeight - r.bottom);
    const down = (e: PointerEvent) => { if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); root.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  if (!items.length) return null;
  const cls = (danger?: boolean): string => clsx("flex min-h-[44px] w-full items-center rounded-xl px-3 text-left text-sm disabled:opacity-40", danger ? "hover:bg-bad/5 hover:text-bad-text focus-visible:text-bad-text" : "hover:bg-stone-2");
  const node = (it: MoreItem): ReactNode => it.href
    ? <a key={it.key} href={it.href} download className={cls(it.danger)} onClick={() => setOpen(false)}>{it.label}</a>
    : <button key={it.key} type="button" className={cls(it.danger)} disabled={busy || it.disabled} onClick={() => { setOpen(false); it.onClick?.(); }} data-testid={`post-more-${it.key}`}>{it.label}</button>;
  return (
    <div className="relative" ref={root}>
      <button type="button" className="btn-ghost min-h-[44px] min-w-[44px]" aria-label={tl("content.cal.act.menu")} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="post-more">⋯</button>
      {open && <div className={clsx("absolute right-0 z-40 max-h-[70vh] min-w-[240px] max-w-[min(92vw,340px)] overflow-auto rounded-2xl border border-line bg-white p-2 shadow-pop", up ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]")} role="menu">{items.filter((it) => !it.danger).map(node)}{items.some((it) => it.danger) && <div className="mx-1 my-1.5 h-px bg-line" aria-hidden />}{items.filter((it) => it.danger).map(node)}</div>}
    </div>
  );
}
