"use client";
/**
 * «Реализовать» — one screen from a plan idea to a finished draft (owner 12.12). Prefilled from the idea: the format, the idea's text as the
 * request, the business (fixed), the language; the plan's own pick of materials is preselected. The person picks videos (Reels: main +
 * b-roll, the same picker as «Новый ролик») or photos (carousel / post), presses ONE button; the work runs on the server and its state
 * is read back from it (a reload, a closed tab, another device). Nothing is published from here.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { t } from "@/i18n";
import { api, errorMessage } from "@/lib/api-client";
import { Icon } from "@/components/ui";
import { MaterialPhotoGrid } from "@/components/content/material-photo-grid";
import { CarouselBrief, PickedStrip } from "@/components/content/carousel/carousel-brief";
import { EMPTY_PLAN, type BriefPlan } from "@/lib/content/carousel/brief-plan";
import { StatusPill } from "@/components/ui/status-pill";
import type { IdeaView } from "@/lib/content/d/ideas";
import { labelYmd } from "@/lib/content/d/pure";
import { pickProblem, readRealiseDraft, realiseDraftKey, realiseStageKey, mayStart, type RealiseDraft, type RealiseFormat, type RealiseLang, type RealiseState } from "@/lib/content/d/realise-pure";
import { clipRoles, mainOfRoles, serverPercent, tapClip } from "@/lib/video-editor/new-video";
import { roughClipPick } from "@/lib/video-editor/intent";
import type { ClipRole } from "@/lib/video-editor/listen";
import { readLangPair, saveLangPair } from "@/lib/video-editor/caption-langs";
import { MaterialPicker, durText, materialPreviewItem, type VideoMaterial } from "../../../video/from-materials";
import { MediaPreview, MediaThumb, type PreviewItem } from "@/components/content/media-preview";
import { ClipHint, ClipToggle, heardLanguage, heardNoSpeech, understoodText, useListening } from "../../../video/clip-roles";

export type RealisePhoto = { assetId: string; thumb: string; src: string; createdAt: string; at?: string; capturedAt?: string | null; description: string | null };
export type RealiseVideo = VideoMaterial;
type Props = {
  idea: IdeaView; initialState: RealiseState; canWrite: boolean; aiReady: boolean;
  format: RealiseFormat; ideaFormat: RealiseFormat; language: RealiseLang;
  /** Reels: «Язык видео» by default (the idea's own language, else the business's); the business's remembered pick wins on the device */
  speechLanguage: RealiseLang;
  /** the idea's text as the request, written for each language */
  requests: Record<RealiseLang, string>;
  photos: RealisePhoto[]; videos: RealiseVideo[]; suggested: { photos: string[]; videos: string[] }; videoOn: boolean;
  /** a carousel started outside the plan («+ Создать», Студия, Library): no plan header, the text box empty with its example */
  quick?: boolean;
  /** a quick carousel with no idea yet (`/content/carousel/new`): «Сделать» makes the idea (redesign 13.12) */
  quickNew?: { business: string; brief: string };
  /** round 3: where «←» goes (the calendar or the plan the person came from); absent = the plan window of the idea */
  back?: { href: string; label: string };
};

const FORMATS: RealiseFormat[] = ["reel", "carousel", "post", "story"];
const LANGS: RealiseLang[] = ["lv", "ru", "en"];
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const CAROUSEL_PCT: Record<string, number> = { brief: 10, compose: 35, images: 65, checks: 88, done: 99 };
function formatText(f: RealiseFormat): string {
  switch (f) { case "reel": return t("content.realise.format.reel"); case "carousel": return t("content.realise.format.carousel"); case "post": return t("content.realise.format.post"); default: return t("content.realise.format.story"); }
}
function formatHint(f: RealiseFormat): string {
  switch (f) { case "reel": return t("content.realise.hint.reel"); case "carousel": return t("content.realise.hint.carousel"); case "post": return t("content.realise.hint.post"); default: return t("content.realise.hint.story"); }
}
const problemText = (p: "need_video" | "need_photo") => (p === "need_video" ? t("content.realise.err.needVideo") : t("content.realise.err.needPhoto"));
/** every server stage has its own words (realise-pure: «plaques» said «Читаю видео…» at 78 %) */
const stageText = (st: RealiseState): string => t(realiseStageKey(st));

export function RealiseScreen({ idea, initialState, canWrite, aiReady, format: format0, ideaFormat, language: lang0, speechLanguage: speech0, requests, photos, videos, suggested, videoOn, quick = false, quickNew, back }: Props) {
  const router = useRouter();
  // the idea the screen works on: a quick carousel gets its id from «Сделать» (until then nothing exists on the server)
  const [ideaId, setIdeaId] = useState(idea.id);
  const [state, setState] = useState<RealiseState>(initialState);
  const [format, setFormat] = useState<RealiseFormat>(format0);
  const [language, setLanguageRaw] = useState<RealiseLang>(lang0);
  const [speech, setSpeech] = useState<RealiseLang>(speech0);
  /** the person tapped «Язык видео» (wins); untouched → it follows the language heard in the talking clips (live 13.12: RU speech, LV forced) */
  const [speechMine, setSpeechMine] = useState(false);
  const [request, setRequestRaw] = useState(requests[lang0]);
  const [edited, setEdited] = useState(false);
  const usable = useMemo(() => new Set(videos.filter((v) => !v.lost).map((v) => v.id)), [videos]);
  const [picked, setPicked] = useState<string[]>(() => suggested.videos.filter((id) => usable.has(id)).slice(0, 4));
  /** the person's taps on the clips (material id → talks / only the picture); the rest is what the server heard (owner 13.12) */
  const [mineRoles, setMineRoles] = useState<Record<string, ClipRole>>({});
  const [photoPick, setPhotoPick] = useState<string[]>(() => suggested.photos.slice(0, 10));
  /** «Понял так»: the reading of the text (carousel), the person may change every item */
  const [plan, setPlan] = useState<BriefPlan>(EMPTY_PLAN);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAllVideos, setShowAllVideos] = useState(false);
  /** owner 15.12: a picked video's thumbnail opens it large (the list as it was when opened: a removed one can be picked back there) */
  const [pickedPreview, setPickedPreview] = useState<{ items: PreviewItem[]; at: number } | null>(null);
  const [restored, setRestored] = useState(false);
  /** pressed «Сделать» on this tab: when the draft is ready, it opens by itself */
  const startedHere = useRef(false);

  // ---- restore what was on this screen (reload / «назад»): the pick, the text, the format, the language
  useEffect(() => {
    try {
      // round 4: the pick lives in localStorage (it survives a closed tab, a crash, the next day); an older session copy is still read
      const d = readRealiseDraft(localStorage.getItem(realiseDraftKey(idea.id)) ?? sessionStorage.getItem(realiseDraftKey(idea.id)));
      if (d) {
        setFormat(d.format); setLanguageRaw(d.language); setRequestRaw(d.edited ? d.request : requests[d.language]); setEdited(d.edited);
        setPicked(d.videos.filter((id) => usable.has(id))); setMineRoles(d.roles ?? {}); setPhotoPick(d.photos.filter((id) => photos.some((p) => p.assetId === id)));
      }
      // «Язык видео»: this screen's own pick, else the business's remembered one from «Новый ролик», else the idea / business default
      const stored = readLangPair(idea.business ?? "")?.speech;
      const sp = d?.speech ?? stored;
      if (sp === "lv" || sp === "ru" || sp === "en") setSpeech(sp);
      if (d?.speechMine) setSpeechMine(true);
    } catch { /* storage off */ }
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  useEffect(() => {
    if (!restored) return;
    const d: RealiseDraft = { format, request, language, photos: photoPick, videos: picked, main: null, edited, speech, ...(speechMine ? { speechMine: true } : {}), roles: mineRoles };
    try { localStorage.setItem(realiseDraftKey(idea.id), JSON.stringify(d)); } catch { /* storage off */ }
  }, [restored, idea.id, format, request, language, photoPick, picked, mineRoles, edited, speech, speechMine]);

  const setLanguage = (l: RealiseLang) => { setLanguageRaw(l); if (!edited) setRequestRaw(requests[l]); };
  const setRequest = (v: string) => { setRequestRaw(v); setEdited(true); };
  const resetRequest = () => { setRequestRaw(requests[language]); setEdited(false); };

  // ---- every picked video is listened to on the server (owner 13.12): talks → spoken pieces and captions, silent → b-roll; one tap turns it
  //      over. The main video (first in the build) is derived, the same rule as «Новый ролик».
  const pickedItems = useMemo(() => picked.map((id) => videos.find((v) => v.id === id)).filter((v): v is RealiseVideo => !!v), [picked, videos]);
  // untouched «Язык видео»: listened without a forced language, and the language heard preselects it (the person's tap wins)
  const listening = useListening(idea.business ?? "", format === "reel" ? picked : [], speechMine ? speech : null, format === "reel" && picked.length > 1);
  const heardLang = heardLanguage(listening.heard, picked);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the untouched pick follows what listening heard, once per change
    if (!speechMine && heardLang && heardLang !== speech) setSpeech(heardLang);
  }, [speechMine, heardLang, speech]);
  // owner 13.12: one plain toggle per clip; the plan's first video is «Основное» at once, the text («за основу IMG_2454») sets them, a tap wins
  const ids = pickedItems.map((v) => v.id);
  const textPick = roughClipPick(request, pickedItems.map((v) => v.name));
  const baseId = (textPick.base ?? []).map((k) => ids[k]).find(Boolean) ?? null;
  const roles = clipRoles(ids, {
    taps: mineRoles, named: { main: textPick.main.map((k) => ids[k]), broll: textPick.broll.map((k) => ids[k]) }, preferMain: baseId,
    heard: (id) => { const h = listening.heard[id]; return h?.state === "speaking" ? "speaking" : h?.state === "broll" ? "broll" : null; },
  });
  const main = format === "reel" && ids.length ? mainOfRoles(ids, roles, baseId) : null;
  const flip = (id: string) => setMineRoles(tapClip(roles, id));
  const toggleVideo = (m: VideoMaterial) => setPicked((xs) => (xs.includes(m.id) ? xs.filter((x) => x !== m.id) : xs.length >= 6 || m.lost ? xs : [...xs, m.id]));
  const togglePhoto = (id: string) => setPhotoPick((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : xs.length >= 10 ? xs : [...xs, id]));

  // ---- the server state: polled while it works (also after a reload); the draft opens by itself for the person who pressed the button
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(async () => {
    try {
      const r = await api<{ state: RealiseState }>(`/api/content/plan/realise?id=${ideaId}`);
      setState(r.state);
      if (r.state.status === "ready" && startedHere.current && r.state.openHref) {
        startedHere.current = false;
        try { localStorage.removeItem(realiseDraftKey(idea.id)); sessionStorage.removeItem(realiseDraftKey(idea.id)); } catch { /* storage off */ }
        router.push(r.state.openHref);
      }
    } catch { /* a short restart: the next tick asks again */ }
  }, [ideaId, idea.id, router]);
  useEffect(() => {
    if (state.status !== "working") return;
    poll.current = setTimeout(() => void refresh(), 3000);
    return () => { if (poll.current) clearTimeout(poll.current); };
  }, [state, refresh]);

  const problem = pickProblem(format, { photos: photoPick.length, videos: picked.length });
  const textShort = request.trim().length < 3;
  async function make() {
    if (busy || problem || textShort) return;
    setBusy(true); setError(null);
    try {
      const ordered = main ? [main, ...picked.filter((x) => x !== main)] : picked;
      const r = await api<{ state: RealiseState; idea?: { id: string } }>("/api/content/plan/realise", { method: "POST", body: {
        ...(quickNew && ideaId === idea.id ? { quickNew: { business: quickNew.business, brief: request } } : { id: ideaId }), format, request, language: format === "carousel" ? plan.language ?? language : language,
        ...(format === "reel" ? { materialIds: ordered, mainId: main, speechLanguage: speech, ...(speechMine ? {} : { speechLanguageAuto: true }), roles: Object.fromEntries(ids.map((id) => [id, roles[id] ?? "broll"])) } : { assetIds: photoPick, ...(format === "carousel" ? { plan } : {}) }),
      } });
      // the pair is remembered for this business, as «Новый ролик» does (its «Язык видео» opens with it next time)
      if (format === "reel" && idea.business) saveLangPair(idea.business, { speech, captions: language });
      startedHere.current = true;
      if (r.idea?.id && r.idea.id !== ideaId) {
        setIdeaId(r.idea.id);
        // a reload now opens the made idea (its state), not a new empty screen
        try { window.history.replaceState(window.history.state, "", `/content/plan/realise/${r.idea.id}?format=${format}`); } catch { /* only the address */ }
      }
      setState(r.state);
      if (r.state.status === "ready" && r.state.openHref) { startedHere.current = false; try { localStorage.removeItem(realiseDraftKey(idea.id)); sessionStorage.removeItem(realiseDraftKey(idea.id)); } catch { /* storage off */ } router.push(r.state.openHref); }
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  const formatLabel = formatText;
  const when = idea.date ? `${labelYmd(idea.date)}${idea.time ? `, ${idea.time}` : ""}` : t("content.realise.noDate");
  const open = mayStart(state);
  const pct = (st: RealiseState) => (st.kind === "reel" ? serverPercent(st.stage ?? "prepare", st.note, 0, st.progress) : CAROUSEL_PCT[st.stage ?? "compose"] ?? 35);

  return (
    <div className="space-y-4 pb-28" data-testid="realise">
      <Link href={back?.href ?? (quick ? "/content/library" : `/content/plan?idea=${idea.id}`)} className="inline-block text-sm font-bold text-primary" data-testid="realise-back">← {back?.label ?? (quick ? t("content.carBrief.back") : t("content.realise.back"))}</Link>
      {/* round 3: the screen says what it is — «Новый пост»; the idea is its subject below */}
      {!quick && <h1 className="h1" data-testid="realise-page-title">{t("content.realise.pageTitle")}</h1>}
      <header className="card space-y-1.5 border-primary/40 bg-primary/5 p-4">
        <p className="flex flex-wrap items-center gap-x-2 text-xs font-bold text-primary">
          <span>{quick ? t("content.carBrief.newCarousel") : t("content.realise.fromPlan")}</span><span>· {BIZ[idea.business ?? ""] ?? ""}</span>{!quick && <span>· {when}</span>}
        </p>
        {!quick && <p className="break-words text-lg font-bold text-ink" data-testid="realise-title">{idea.title}</p>}
        {idea.hook && <p className="text-sm text-muted">{idea.hook}</p>}
      </header>

      {state.status === "working" && (
        <div className="card space-y-2 p-4" role="status" data-testid="realise-working">
          <div className="flex items-center justify-between gap-2 font-semibold"><span className="min-w-0 break-words">{stageText(state)}{state.note ? ` · ${state.note}` : ""}</span><span className="num shrink-0">{pct(state)}%</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-stone-2" aria-hidden="true"><div className="h-full bg-primary transition-[width]" style={{ width: `${pct(state)}%` }} /></div>
          <p className="text-xs text-muted">{t("content.realise.canClose")}</p>
        </div>
      )}
      {(state.status === "ready" || state.status === "published") && (
        <div className="card space-y-3 border-ok/40 p-4" data-testid="realise-ready">
          <p className="flex flex-wrap items-center gap-2"><StatusPill tone="done">{state.status === "published" ? t("content.realise.status.published") : t("content.realise.status.ready")}</StatusPill><span className="text-sm text-muted">{state.kind ? formatLabel(state.kind) : ""}</span></p>
          {state.speech === "no_speech" && <p className="text-sm">{t("montage.build.noSpeech")}</p>}
          {state.speech === "failed" && <p className="text-sm">{t("montage.build.speechFailed")}</p>}
          <div className="flex flex-wrap gap-2">
            {state.openHref && <Link href={state.openHref} className="btn-primary min-h-[44px] px-4" data-testid="realise-open">{state.kind === "reel" && state.projectId ? t("content.realise.openMontage") : t("content.realise.openDraft")}</Link>}
            {state.kind === "reel" && state.projectId && state.postId && <Link href={`/content/posts/${state.postId}`} className="btn-ghost min-h-[44px] px-4">{t("content.realise.openPost")}</Link>}
            <Link href="/content/plan" className="btn-quiet min-h-[44px] px-4">{t("content.realise.toPlan")}</Link>
          </div>
          <p className="text-xs text-muted">{t("content.realise.noPublish")}</p>
        </div>
      )}
      {state.status === "failed" && (
        <div className="card space-y-1 border-bad/40 bg-bad/5 p-4" role="alert" data-testid="realise-failed">
          <p className="font-semibold text-bad-text">{t("content.realise.status.failed")}</p>
          {state.message && <p className="text-sm">{state.message}</p>}
          <p className="text-xs text-muted">{t("content.realise.retryHint")}</p>
          {state.openHref && <Link href={state.openHref} className="btn-quiet">{t("content.realise.openDraft")}</Link>}
        </div>
      )}

      {open && canWrite && (
        <>
          <section className="card space-y-3 p-4" aria-label={t("content.realise.what")}>
            <div>
              <span className="label">{t("content.realise.what")}</span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={t("content.realise.what")}>
                {FORMATS.filter((f) => f !== "reel" || videoOn).map((f) => (
                  <button key={f} type="button" role="radio" aria-checked={format === f} onClick={() => setFormat(f)} data-testid={`realise-format-${f}`}
                    className={clsx("min-h-[56px] rounded-[10px] border p-2.5 text-left transition", format === f ? "border-primary bg-primary/10" : "border-line hover:bg-stone-2")}>
                    <span className="flex items-center gap-1.5 text-sm font-bold"><Icon name={f} className="h-4 w-4" />{formatLabel(f)}</span>
                    <span className="block text-micro text-muted">{f === ideaFormat ? t("content.realise.asPlanned") : formatHint(f)}</span>
                  </button>
                ))}
              </div>
            </div>
            {format === "reel" && (
              // «Язык видео»: the language spoken in the main video (its speech is recognised in it), apart from the captions' language
              <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t("montage.langs.video")} data-testid="realise-speech-lang">
                <span className="label mb-0 mr-1">{t("montage.langs.video")}</span>
                {/* round 2: by default the language is the one heard in the clips («Авто»); a tap on a language fixes it */}
                <button type="button" role="radio" aria-checked={!speechMine} onClick={() => setSpeechMine(false)} data-testid="realise-speech-auto" className={clsx("chip min-h-[36px] border px-3", !speechMine ? "border-primary bg-primary text-white" : "border-line bg-white")}>{heardLang ? t("content.realise.speechAutoHeard", { lang: heardLang.toUpperCase() }) : t("content.realise.speechAuto")}</button>
                {LANGS.map((l) => <button key={l} type="button" role="radio" aria-checked={speechMine && speech === l} onClick={() => { setSpeech(l); setSpeechMine(true); }} data-testid={`realise-speech-${l}`} className={clsx("chip min-h-[36px] border px-3", speechMine && speech === l ? "border-primary bg-primary text-white" : "border-line bg-white")}>{l.toUpperCase()}</button>)}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="label mb-0 mr-1">{format === "reel" ? t("content.realise.langCaptions") : t("content.realise.lang")}</span>
              {LANGS.map((l) => <button key={l} type="button" aria-pressed={language === l} onClick={() => setLanguage(l)} className={clsx("chip min-h-[36px] border px-3", language === l ? "border-primary bg-primary text-white" : "border-line bg-white")}>{l.toUpperCase()}</button>)}
            </div>
            {format === "reel" && <p className="text-xs text-muted" data-testid="realise-langs-hint">{t("content.realise.langsHint")}</p>}
            {format === "carousel" ? (
              <CarouselBrief business={idea.business ?? ""} brief={request} onBrief={setRequest} picked={photoPick} photos={photos} plan={plan} onPlan={setPlan} />
            ) : (
            <label className="block">
              <span className="label">{format === "reel" ? t("content.realise.requestReel") : t("content.realise.request")}</span>
              <textarea className="input min-h-[140px] resize-y" rows={6} maxLength={4000} value={request} onChange={(e) => setRequest(e.target.value)} data-testid="realise-request" />
            </label>
            )}
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>{format === "reel" ? t("content.realise.requestHintReel") : t("content.realise.requestHint")}</span>
              {edited && <button type="button" className="font-bold text-primary underline" onClick={resetRequest}>{t("content.realise.resetRequest")}</button>}
            </p>
          </section>

          {format === "reel" ? (
            <section className="card space-y-3 p-4" aria-label={t("content.realise.videos")} data-testid="realise-videos">
              <h2 className="h2">{t("content.realise.videos")}</h2>
              {pickedItems.length > 0 ? (
                <>
                {pickedItems.length > 1 && <p className="text-xs text-muted" data-testid="realise-roles-hint">{t("montage.roles.hint")}</p>}
                <ul className="divide-y divide-line rounded-xl border border-line" aria-label={t("montage.roles.aria")}>
                  {pickedItems.map((v) => (
                    <li key={v.id} className="flex items-center gap-2 px-3 py-2" data-testid={v.id === main ? "realise-main" : roles[v.id] === "speaking" ? "realise-talks" : "realise-broll"} data-role={roles[v.id]}>
                      <button type="button" className="shrink-0 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" aria-label={t("montage.preview.open", { name: v.name })} data-testid="realise-picked-preview"
                        onClick={() => setPickedPreview({ items: pickedItems.map(materialPreviewItem), at: pickedItems.indexOf(v) })}>
                        <MediaThumb poster={`/api/pool/${v.assetId}/thumb`} video={v.lost ? null : `/api/pool/${v.assetId}/original`} className="h-12 w-9 rounded" />
                      </button>
                      <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-medium" translate="no">{v.name}</span><span className="block text-xs text-muted">{durText(v.durationSec)}</span>{pickedItems.length > 1 && <ClipHint heard={listening.heard[v.id] ?? null} role={roles[v.id] ?? "broll"} onMakeMain={() => flip(v.id)} />}</span>
                      {pickedItems.length > 1
                        ? <ClipToggle name={v.name} role={roles[v.id] ?? "broll"} onlyMain={roles[v.id] === "speaking" && ids.filter((id) => roles[id] === "speaking").length === 1} onTap={() => flip(v.id)} testId={v.id === main ? "realise-main-role" : "realise-role"} silent={heardNoSpeech(listening.heard[v.id])} />
                        : <span className="chip shrink-0 bg-ink text-white" data-testid="realise-single-role">{heardNoSpeech(listening.heard[v.id]) ? t("montage.roles.mainSilent") : listening.heard[v.id]?.state === "speaking" ? t("montage.start.wp1.main") : t("montage.roles.mainPlain")}</span>}
                      <button type="button" className="btn-quiet min-h-[36px] shrink-0 !px-2" onClick={() => toggleVideo(v)} aria-label={t("montage.start.wp1.removeOne", { name: v.name })}><Icon name="x" className="h-4 w-4" /></button>
                    </li>
                  ))}
                </ul>
                {pickedItems.length > 1 && <p className="text-sm" role="status" data-testid="realise-understood">{understoodText(pickedItems.map((v) => ({ name: v.name, role: roles[v.id] ?? "broll", base: v.id === baseId })), textPick.moments)}</p>}
                </>
              ) : <p className="text-sm text-muted">{t("content.realise.pickVideos")}</p>}
              {suggested.videos.length > 0 && picked.length > 0 && picked.every((x) => suggested.videos.includes(x)) && <p className="text-xs text-muted">{t("content.realise.suggested")}</p>}
              {pickedPreview && <MediaPreview items={pickedPreview.items} at={pickedPreview.at} onAt={(i) => setPickedPreview(i == null ? null : { ...pickedPreview, at: i })} pickedCount={picked.length}
                picked={(it) => picked.includes(it.key)} blocked={(it) => (picked.includes(it.key) || picked.length < 6 ? null : t("montage.start.wp1.matFull"))}
                onToggle={(it) => { const v = videos.find((x) => x.id === it.key); if (v) toggleVideo(v); }} />}
              {(showAllVideos || picked.length === 0)
                ? <MaterialPicker materials={videos} business={idea.business ?? ""} pickedIds={picked} onToggle={toggleVideo} full={picked.length >= 6} />
                : <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setShowAllVideos(true)} data-testid="realise-more-videos"><Icon name="grid" className="h-4 w-4" />{t("content.realise.moreVideos")}</button>}
            </section>
          ) : (
            <section className="card space-y-3 p-4" aria-label={t("content.realise.photos")} data-testid="realise-photos">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="h2">{t("content.realise.photos")}</h2>
                {photoPick.length > 0 && <button type="button" className="btn-quiet" onClick={() => setPhotoPick([])}>{t("content.realise.clearPhotos")}</button>}
              </div>
              <p className="text-xs text-muted">{format === "carousel" ? t("content.realise.photosHintCarousel") : t("content.realise.photosHintPost")} {t("content.realise.photosByDate")} {t("montage.preview.photoHint")}</p>
              {/* the pick in its order, above the (long) grid by days: a preselected photo is seen at once, not somewhere down the list */}
              <PickedStrip photos={photos} picked={photoPick} onChange={setPhotoPick} />
              {photoPick.length > 0 && suggested.photos.length > 0 && photoPick.every((x) => suggested.photos.includes(x)) && <p className="text-xs text-muted">{t("content.realise.suggested")}</p>}
              {photos.length === 0 ? <p className="text-sm text-muted">{t("content.realise.noPhotos")}</p> : (
                // round 4: no scroll box inside the page (a wheel over it picked photos by accident): the grid grows with the page
                <MaterialPhotoGrid photos={photos} picked={(p) => photoPick.includes(p.assetId)} onPick={(p) => togglePhoto(p.assetId)}
                  preview={{ pickedCount: photoPick.length, blocked: () => (photoPick.length >= 10 ? t("montage.preview.photoFull", { n: 10 }) : null) }}
                  badge={(p) => { const i = photoPick.indexOf(p.assetId); return i >= 0 ? i + 1 : null; }} />
              )}
            </section>
          )}

          {format === "carousel" && (
            <details className="card p-4" data-testid="carousel-more">
              <summary className="cursor-pointer text-sm font-bold">{t("content.carBrief.more")}</summary>
              <p className="mt-2 text-xs text-muted">{t("content.carBrief.moreHint")}</p>
              <Link href={`/content/studio?format=carousel&advanced=1&biz=${idea.business ?? ""}`} className="btn-ghost mt-2 min-h-[44px]" data-testid="carousel-advanced">{t("content.carBrief.moreOpen")}</Link>
            </details>
          )}
          <div className="sticky bottom-0 z-20 -mx-1 rounded-t-xl border border-line bg-white/95 p-3 shadow-lg backdrop-blur" data-testid="realise-bar">
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-sm">
                <b>{formatLabel(format)}</b>{" · "}
                {format === "reel" ? t("content.realise.pickedVideos", { n: picked.length }) : t("content.realise.pickedPhotos", { n: photoPick.length })}
                {problem && <span className="block text-xs text-warn-text">{problemText(problem)}</span>}
                {!problem && textShort && <span className="block text-xs text-warn-text">{t("content.realise.err.needText")}</span>}
                {!aiReady && <span className="block text-xs text-muted">{t("content.realise.noAi")}</span>}
                {error && <span role="alert" className="block text-xs font-semibold text-bad-text">{error}</span>}
              </p>
              <button type="button" className="btn-primary min-h-[48px] px-6 text-base" disabled={busy || !!problem || textShort} onClick={() => void make()} data-testid="realise-make">
                {busy ? t("content.realise.starting") : state.status === "failed" ? t("content.realise.makeAgain") : t("content.realise.make")}
              </button>
            </div>
          </div>
        </>
      )}
      {open && !canWrite && <p className="card p-4 text-sm text-muted">{t("content.realise.readOnly")}</p>}
    </div>
  );
}
