"use client";
/**
 * Home composer and work board on «Сегодня» — Social Assist «Главная» (workspace-readiness.tsx: composer, DashboardWorkboard,
 * DashboardActivityGrid; ai-composer.tsx; idea-chips.tsx) with the «Добавьте к запросу» add-ons of SA create-prompt.tsx
 * (Цель / Повод / Лучшие / Ниша / Тренды, «Повторить лучшее»). Same regions, controls, keys, states and hand-offs as SA;
 * the look is the panel's (cards, chips, buttons). The business comes from the header switch and one request never mixes brands;
 * the content language is one per request (the brand's, lv by default) and every brief line is written in it.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { uploadFile } from "@/components/marketing/pool-uploader";
import { currentLocale, intlLocale, t } from "@/i18n";
import { STYLE_PRESETS, STYLE_PRESET_IDS, type StylePresetId } from "@/lib/content-core/carousel-style-presets";
import { rigaToday, upcomingOccasionsFor, type UpcomingOccasion } from "@/lib/content-core/seasonal";
import {
  BRIEF_MAX, BRIEF_URL_MAX, HOME_DRAFT_KEY, HOME_MODE_KEY, PHOTO_LIMIT, PHOTO_TYPES, PLAN_GOAL_MAX, PLAN_GOAL_MIN,
  homeBrief, ideaStarters, isPhoto, launchOrigin, planHref, stashBrief, studioHref, submitFormOnShortcut,
  type ContentLang, type HomeMode, type TrendPick,
} from "@/lib/content/home-brief";
import type { ContentOverview } from "@/lib/content/home-overview";

type Biz = "polar" | "homestory";
const LANGS: ContentLang[] = ["lv", "ru", "en"];
const BIZ_KEY = "gp-home-business";
const designKey = (b: Biz) => `gp-home-design:${b}`;
const FORMATS = ["4:5", "1:1", "9:16"] as const;
const langName = (): Record<ContentLang, string> => ({ lv: t("content.home.langLv"), ru: t("content.home.langRu"), en: t("content.home.langEn") });
/** SA FormatPill: Feed 4:5, Square 1:1, Stories 9:16. The panel renders 4:5 only (1:1 and 9:16 come with the format package), so they are shown but cannot be picked. */
const formatName = (): Record<(typeof FORMATS)[number], string> => ({ "4:5": t("content.home.format45"), "1:1": t("content.home.format11"), "9:16": t("content.home.format916") });

const safe = <T,>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };
const readSession = (k: string) => safe(() => window.sessionStorage.getItem(k), null);
const writeSession = (k: string, v: string | null) => safe(() => { if (v === null) window.sessionStorage.removeItem(k); else window.sessionStorage.setItem(k, v); }, undefined);
const readLocal = (k: string) => safe(() => window.localStorage.getItem(k), null);
const writeLocal = (k: string, v: string) => safe(() => window.localStorage.setItem(k, v), undefined);

/** SA `rovingIndex`: arrows/Home/End move inside a radiogroup or tablist. */
function rovingIndex(key: string, current: number, length: number): number | null {
  if (key === "ArrowRight" || key === "ArrowDown") return (current + 1) % length;
  if (key === "ArrowLeft" || key === "ArrowUp") return (current - 1 + length) % length;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return null;
}

/** SA `useAutosize(field, value, 84, 1, 190)`: the field grows with its text up to a ceiling. */
function useAutosize(ref: React.RefObject<HTMLTextAreaElement | null>, value: string, min: number, maxPx: number) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const max = Math.min(window.innerHeight, maxPx);
    el.style.height = "auto";
    el.style.height = `${Math.max(min, Math.min(el.scrollHeight, max))}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }, [ref, value, min, maxPx]);
}

// ------------------------------------------------------------------ pills (SA ai-composer: ComposerSelect / ComposerStatic / ComposerModeSwitch)

const PILL = "inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-field-line bg-white px-3 text-small text-ink focus-within:ring-2 focus-within:ring-primary";

function PillSelect({ icon, label, prefix, value, options, onChange, disabled }: { icon: string; label: string; prefix?: string; value: string; options: ReadonlyArray<{ value: string; label: string; disabled?: boolean }>; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <label className={clsx(PILL, disabled && "opacity-50")}>
      <Icon name={icon} className="h-4 w-4 shrink-0 text-muted" />
      {prefix && <span className="text-muted">{prefix}</span>}
      <select aria-label={label} className="max-w-[11rem] cursor-pointer appearance-none truncate bg-transparent font-semibold focus:outline-none" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
      <Icon name="chevron" className="h-3 w-3 shrink-0 rotate-90 text-muted" />
    </label>
  );
}

function PillStatic({ icon, prefix, value }: { icon: string; prefix: string; value: string }) {
  return <span className={PILL}><Icon name={icon} className="h-4 w-4 shrink-0 text-muted" /><span className="text-muted">{prefix}</span><strong>{value}</strong></span>;
}

function ModeSwitch<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void; disabled?: boolean }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = rovingIndex(e.key, i, options.length);
    if (next === null) return;
    e.preventDefault(); onChange(options[next]!.value); refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full border border-field-line bg-white p-0.5">
      {options.map((o, i) => (
        <button key={o.value} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={o.value === value} tabIndex={i === current ? 0 : -1} disabled={disabled}
          onClick={() => onChange(o.value)} onKeyDown={(e) => onKey(e, i)}
          className={clsx("min-h-[32px] rounded-full px-3 text-small font-semibold", o.value === value ? "bg-ink text-white" : "text-ink-2 hover:bg-stone-2")}>{o.label}</button>
      ))}
    </div>
  );
}

/** Local previews of the picked photos (SA ComposerTray: 44 px thumbnails, name, remove), revoked on change. */
function PhotoTray({ files, onRemove, disabled, error }: { files: File[]; onRemove: (i: number) => void; disabled?: boolean; error?: string | null }) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const next = files.map((f) => URL.createObjectURL(f));
    setUrls(next);
    return () => next.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);
  if (!files.length && !error) return null;
  return (
    <div className="space-y-1.5 border-t border-line pt-2">
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={t("content.home.photos")}>
          {files.map((f, i) => (
            <li key={`${f.name}-${f.size}-${i}`} className="flex items-center gap-2 rounded-field border border-line bg-white py-1 pl-1 pr-2 text-micro">
              {urls[i] ? <img src={urls[i]} alt="" width={44} height={44} className="h-11 w-11 rounded-chip object-cover" /> : <span className="flex h-11 w-11 items-center justify-center"><Icon name="image" className="h-4 w-4" /></span>}
              <span className="max-w-[8rem] truncate">{f.name}</span>
              <button type="button" disabled={disabled} onClick={() => onRemove(i)} aria-label={t("content.home.removePhoto", { name: f.name })} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-stone-2"><Icon name="x" className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && <p className="text-micro text-muted">{t("content.home.photoNote")}</p>}
      {error && <p role="alert" className="text-micro font-semibold text-bad-text">{error}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ the composer

export type HomeComposerProps = {
  /** Businesses the person may create content for (content.write), never mixed in one request. */
  businesses: Biz[];
  /** The header switch: one business, or «Все» (then the composer asks which one, remembered). */
  scope: Biz | "all";
  languages: Record<Biz, ContentLang>;
  colors: Partial<Record<Biz, string[]>>;
  /** Pickable carousel design templates (server `PICKABLE_TEMPLATES`). */
  templates: string[];
  flags: { carousel: boolean; plan: boolean; library: boolean; trends: boolean };
  aiReady: boolean;
};

type Best = { id: string; title: string; request: string };
type Card = { id: string; title: string; angle?: string | null; sourceUrl?: string | null; kind: string; observedAt?: string | null };
type Video = { id: string; title: string; url: string; network: string; views?: number; author?: string };
type Manual = { id: string; title: string; url: string | null; note: string | null; network: string };
type Tab = "style" | "occasion" | "best" | "niche" | "trend";
const BIZ_NAME: Record<Biz, string> = { polar: "Polar", homestory: "HomeStory" };

export function HomeComposer(p: HomeComposerProps) {
  const router = useRouter();
  const ui = currentLocale();
  const [isNavigating, startNavigation] = useTransition();
  const fixed: Biz | null = p.scope !== "all" && p.businesses.includes(p.scope) ? p.scope : p.businesses.length === 1 ? p.businesses[0]! : null;
  const [business, setBusinessState] = useState<Biz>(fixed ?? p.businesses[0] ?? "polar");
  // The last business is kept in the browser (SA rememberBrand); read after mount so server and client agree.
  useEffect(() => { if (fixed) { setBusinessState(fixed); return; } const saved = readLocal(BIZ_KEY); if (saved === "polar" || saved === "homestory") { if (p.businesses.includes(saved)) setBusinessState(saved); } }, [fixed, p.businesses]);
  // Another business by hand: picks of the old one do not travel (never mix brands): add-ons, photos, «Повторить лучшее».
  const setBusiness = (b: Biz) => {
    if (b === business) return;
    setBusinessState(b); writeLocal(BIZ_KEY, b);
    setOccasionId(null); setTrend(null); setQuery(null); setUsedBest(false); setPhotos([]); setPhotoError(null);
  };

  const planReady = p.flags.plan;
  const carouselReady = p.flags.carousel;
  const [mode, setModeState] = useState<HomeMode>(carouselReady ? "carousel" : "plan");
  useEffect(() => { const saved = readLocal(HOME_MODE_KEY); if (saved === "plan" && planReady) setModeState("plan"); else if (saved === "carousel" && carouselReady) setModeState("carousel"); }, [planReady, carouselReady]);
  const setMode = (m: HomeMode) => { setModeState(m); setError(null); writeLocal(HOME_MODE_KEY, m); };
  const planMode = mode === "plan";

  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useAutosize(field, text, 84, 190);

  const [langChoice, setLangChoice] = useState<ContentLang | null>(null);
  const language: ContentLang = langChoice ?? p.languages[business] ?? "lv";
  const [preset, setPreset] = useState<StylePresetId>("auto");
  const [design, setDesign] = useState("auto");
  const [designOpen, setDesignOpen] = useState(false);
  useEffect(() => { const d = readLocal(designKey(business)); setDesign(d && (d === "style" || p.templates.includes(d)) ? d : "auto"); }, [business, p.templates]);
  const pickDesign = (d: string) => { setDesign(d); writeLocal(designKey(business), d); setDesignOpen(false); };

  const [photos, setPhotos] = useState<File[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const addPhotos = (list: FileList | null) => {
    const picked = Array.from(list ?? []), ok = picked.filter(isPhoto);
    setPhotoError(ok.length < picked.length ? t("content.home.photoBad") : null);
    setPhotos((cur) => [...cur, ...ok].slice(0, PHOTO_LIMIT));
  };

  // ---- add-ons (SA create-prompt): picks show as chips with ×, merged into the brief on submit
  const [occasionId, setOccasionId] = useState<string | null>(null);
  const [trend, setTrend] = useState<(TrendPick & { niche?: boolean }) | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [usedBest, setUsedBest] = useState(false);
  const [fold, setFold] = useState(false);
  const [tab, setTab] = useState<Tab>("style");
  const [repeating, setRepeating] = useState(false);

  // Unsent request survives a reload in this tab (SA sessionStorage draft); files cannot be kept and are not.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    const raw = readSession(HOME_DRAFT_KEY);
    const d = safe(() => (raw ? JSON.parse(raw) as Record<string, unknown> : null), null);
    if (d) {
      if (typeof d.text === "string") setText(d.text.slice(0, planMode ? PLAN_GOAL_MAX : BRIEF_MAX));
      if (typeof d.preset === "string" && (STYLE_PRESET_IDS as readonly string[]).includes(d.preset)) setPreset(d.preset as StylePresetId);
      if (typeof d.occasionId === "string") setOccasionId(d.occasionId);
      if (typeof d.query === "string") setQuery(d.query);
      if (d.trend && typeof d.trend === "object" && typeof (d.trend as TrendPick).title === "string") setTrend(d.trend as TrendPick);
    }
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    const empty = !text.trim() && preset === "auto" && !occasionId && !trend && !query;
    writeSession(HOME_DRAFT_KEY, empty ? null : JSON.stringify({ text, preset, occasionId, trend, query }));
  }, [hydrated, text, preset, occasionId, trend, query]);

  // Occasions are computed after mount so server and browser agree on «today» (SA). Per business: Polar has its own list.
  const [occasions, setOccasions] = useState<UpcomingOccasion[]>([]);
  useEffect(() => setOccasions(upcomingOccasionsFor(business, rigaToday(), 60, 6)), [business]);
  const occasion = occasions.find((o) => o.id === occasionId) ?? null;

  // «Лучшие»: the business's approved/published posts (library «Лучшие»), loaded at once for the «Повторить лучшее» chips.
  const [best, setBest] = useState<Best[]>([]);
  useEffect(() => {
    setBest([]);
    if (!carouselReady || (!p.flags.library && !p.flags.trends)) return;
    let live = true;
    const url = p.flags.library ? `/api/content/library?view=best&business=${business}` : `/api/content/trends?tab=styles&business=${business}`;
    api<{ best: { id: string; brief: string; caption: string }[] }>(url).then((r) => {
      if (live) setBest((r.best ?? []).filter((b) => b.brief.trim().length >= 5).map((b) => ({ id: b.id, title: (b.caption.trim().split("\n")[0] || b.brief).slice(0, 80), request: b.brief.trim().slice(0, BRIEF_MAX) })));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [business, carouselReady, p.flags.library, p.flags.trends]);

  // Trends and niche: loaded when the add-ons are first opened (and again for another business).
  type TrendData = { cards: Card[]; niche: Card[]; videos: Video[]; manual: Manual[]; keywords: string[] };
  const [trendData, setTrendData] = useState<TrendData | null>(null);
  const [trendsFailed, setTrendsFailed] = useState(false);
  const [asked, setAsked] = useState<{ word: string; items: string[] }[] | null>(null);
  const [trendsWanted, setTrendsWanted] = useState(false);
  useEffect(() => { if (fold) setTrendsWanted(true); }, [fold]);
  useEffect(() => {
    setTrendData(null); setAsked(null); setTrendsFailed(false);
    if (!trendsWanted || !p.flags.trends) return;
    let live = true;
    const q = (tabName: string) => api<Record<string, unknown>>(`/api/content/trends?tab=${tabName}&business=${business}`);
    Promise.allSettled([q("general"), q("niche"), q("video"), q("manual")]).then(([g, n, v, m]) => {
      if (!live) return;
      const val = (r: PromiseSettledResult<Record<string, unknown>>) => (r.status === "fulfilled" ? r.value : null);
      const gen = val(g), nic = val(n), vid = val(v), man = val(m);
      if (!gen && !nic && !vid && !man) { setTrendsFailed(true); return; }
      const keywords = ((gen?.settings ?? nic?.settings) as { keywords?: string[] } | undefined)?.keywords ?? [];
      setTrendData({ cards: (gen?.cards as Card[]) ?? [], niche: (nic?.cards as Card[]) ?? [], videos: (vid?.videos as Video[]) ?? [], manual: (man?.items as Manual[]) ?? [], keywords });
      if (keywords.length) api<{ groups: { word: string; items: string[] }[] }>("/api/content/trends", { method: "POST", body: { action: "suggest", business } })
        .then((r) => { if (live) setAsked(r.groups ?? []); }).catch(() => { if (live) setAsked([]); });
      else setAsked([]);
    });
    return () => { live = false; };
  }, [trendsWanted, business, p.flags.trends]);


  const applyBest = (request: string) => { setUsedBest(true); setText((prev) => (prev.trim() ? `${prev.trim()}\n\n${request}` : request)); setError(null); field.current?.focus(); };
  // SA «Повторить лучшее»: the request replaces the text and creation starts at once (autostart), like any «Создать».
  const repeatBest = (request: string) => { setUsedBest(true); setText(request); setError(null); setRepeating(true); };
  useEffect(() => { if (repeating) { setRepeating(false); form.current?.requestSubmit(); } }, [repeating, text]);

  const toggle = <T,>(cur: T | null, v: T, set: (n: T | null) => void) => { set(cur === v ? null : v); setError(null); };
  type Chip = { key: string; kind: string; label: string; clear: () => void };
  const chips: Chip[] = [];
  if (preset !== "auto") chips.push({ key: "style", kind: t("content.home.chipGoal"), label: STYLE_PRESETS[preset].label[ui], clear: () => setPreset("auto") });
  if (occasion) chips.push({ key: "occasion", kind: t("content.home.chipOccasion"), label: occasion.name[ui], clear: () => setOccasionId(null) });
  if (query) chips.push({ key: "query", kind: t("content.home.chipQuery"), label: query, clear: () => setQuery(null) });
  if (trend) chips.push({ key: "trend", kind: t("content.home.chipTrend"), label: trend.title, clear: () => setTrend(null) });
  // A pick made earlier (restored draft) keeps the add-ons open so the person sees what is attached to the request.
  const addonPicks = chips.filter((c) => c.key !== "style").length;
  useEffect(() => { if (addonPicks > 0) setFold(true); }, [addonPicks]);

  const planLength = text.trim().length;
  const planReason = planLength < PLAN_GOAL_MIN ? t("content.home.planShort") : planLength > PLAN_GOAL_MAX ? t("content.home.planLong", { n: PLAN_GOAL_MAX }) : "";
  const busy = isNavigating || uploading !== null;
  const limit = planMode ? PLAN_GOAL_MAX : BRIEF_MAX;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (planMode) {
      if (planReason) { setError(planReason); field.current?.focus(); return; }
      writeSession(HOME_DRAFT_KEY, null);
      startNavigation(() => router.push(planHref({ business, language, goal: text })));
      return;
    }
    const brief = homeBrief({ lang: language, text, occasionStarter: occasion ? occasion.starter[language] : null, trend, query });
    if (!text.trim() && !occasion && !trend && !query) { setError(t("content.home.promptEmpty")); field.current?.focus(); return; }
    if (brief.length > BRIEF_MAX) { setError(t("content.home.tooLong", { n: BRIEF_MAX })); field.current?.focus(); return; }
    // Photos go to the business's materials first: the studio picks them from there (the panel's path for every photo).
    let assets: string[] = [];
    if (photos.length) {
      setUploading({ done: 0, total: photos.length });
      try {
        for (const [i, f] of photos.entries()) {
          const u = await uploadFile(f, business, () => undefined);
          if (u.assetId) assets.push(u.assetId);
          setUploading({ done: i + 1, total: photos.length });
        }
      } catch (err) {
        setUploading(null); setPhotoError(t("content.home.photoUploadFailed", { reason: err instanceof Error ? err.message : "" }));
        return;
      }
      setUploading(null);
    }
    assets = [...new Set(assets)];
    writeSession(HOME_DRAFT_KEY, null);
    const ref = brief.length > BRIEF_URL_MAX ? stashBrief(window.sessionStorage, brief) : null;
    const from = launchOrigin({ preset, occasion: Boolean(occasion), trend, trendFromNiche: trend?.niche, query, best: usedBest });
    startNavigation(() => router.push(studioHref({ business, language, brief, briefRef: ref, preset, design, assets, from, autostart: true })));
  }

  const modeOptions = [...(carouselReady ? [{ value: "carousel" as const, label: t("content.home.modeCarousel") }] : []), ...(planReady ? [{ value: "plan" as const, label: t("content.home.modePlan") }] : [])];
  const designLabel = (d: string) => (d === "auto" ? t("content.design.auto") : d === "style" ? t("content.design.style") : templateLabel(d));
  const starters = useMemo(() => ideaStarters(ui, language, BIZ_NAME[business]), [ui, language, business]);
  const openTrends = () => { setFold(true); setTab("trend"); requestAnimationFrame(() => document.getElementById("home-addons")?.scrollIntoView({ behavior: "smooth", block: "start" })); };
  const fieldId = useId();
  const errId = `${fieldId}-err`;

  return (
    <section aria-labelledby={`${fieldId}-title`} className="space-y-3" data-testid="home-composer">
      <div>
        <span className="flex items-center gap-1.5 text-micro font-semibold text-muted"><Icon name="spark" className="h-4 w-4" />{t("content.home.startLabel")}</span>
        <h2 id={`${fieldId}-title`} className="h2 mt-1">{t("content.home.startTitle")}</h2>
        <p className="text-small text-muted">{planMode ? t("content.home.planHelp") : t("content.home.startHelp")}</p>
      </div>

      <form ref={form} onSubmit={submit} noValidate aria-label={planMode ? t("content.home.planLabel") : t("content.home.promptLabel")} aria-busy={busy}
        className={clsx("card space-y-2 p-3 sm:p-4", error && "ring-2 ring-bad/50")}>
        <label className="sr-only" htmlFor={fieldId}>{planMode ? t("content.home.planLabel") : t("content.home.promptLabel")}</label>
        <textarea ref={field} id={fieldId} rows={1} value={text} onKeyDown={submitFormOnShortcut} maxLength={limit}
          placeholder={planMode ? t("content.home.planPlaceholder") : t("content.home.promptPlaceholder")} aria-invalid={error ? true : undefined} aria-describedby={error ? errId : undefined}
          onChange={(e) => { setText(e.target.value); setError(null); }}
          className="block w-full resize-none border-0 bg-transparent p-1 text-body placeholder:text-muted focus:outline-none" />
        {!planMode && <PhotoTray files={photos} disabled={busy} error={photoError} onRemove={(i) => setPhotos((cur) => cur.filter((_, n) => n !== i))} />}
        <div className="flex min-h-[18px] items-center justify-between gap-2 text-micro">
          {error ? <p id={errId} role="alert" className="font-semibold text-bad-text">{error}</p> : <span />}
          {text.length > limit - (planMode ? 100 : 800) && <span className="num text-muted">{text.length} / {limit}</span>}
        </div>
        <div className="flex flex-wrap items-end justify-between gap-2 border-t border-line pt-2">
          <div role="group" aria-label={planMode ? t("content.home.planSettings") : t("content.home.carouselSettings")} className="flex min-w-0 flex-wrap items-center gap-1.5">
            {modeOptions.length > 1 && <ModeSwitch label={t("content.home.mode")} value={mode} onChange={setMode} disabled={busy} options={modeOptions} />}
            {!planMode && photos.length < PHOTO_LIMIT && (
              <label className={clsx(PILL, "cursor-pointer hover:bg-stone-2", busy && "pointer-events-none opacity-50")} title={t("content.home.photoNote")}>
                <Icon name="image" className="h-4 w-4 text-muted" />
                <span>{t("content.home.photosShort")}{photos.length > 0 && <span className="num text-muted"> {photos.length}/{PHOTO_LIMIT}</span>}</span>
                <input type="file" multiple accept={PHOTO_TYPES.join(",")} className="sr-only" aria-label={t("content.home.addPhotos")} disabled={busy} onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
              </label>
            )}
            {fixed ? <PillStatic icon="overview" prefix={t("content.home.forBusiness")} value={BIZ_NAME[fixed]} />
              : <PillSelect icon="overview" label={t("content.home.business")} value={business} onChange={(v) => setBusiness(v as Biz)} disabled={busy} options={p.businesses.map((b) => ({ value: b, label: BIZ_NAME[b] }))} />}
            <PillSelect icon="web" label={t("content.home.language")} value={language} onChange={(v) => setLangChoice(v as ContentLang)} disabled={busy} options={LANGS.map((l) => ({ value: l, label: langName()[l] }))} />
            {!planMode && <PillSelect icon="flask" label={t("content.home.goalLabel")} prefix={t("content.home.goal")} value={preset} disabled={busy}
              onChange={(v) => { if ((STYLE_PRESET_IDS as readonly string[]).includes(v)) setPreset(v as StylePresetId); }} options={STYLE_PRESET_IDS.map((id) => ({ value: id, label: STYLE_PRESETS[id].label[ui] }))} />}
            {!planMode && (
              <button type="button" className={clsx(PILL, "hover:bg-stone-2")} aria-haspopup="dialog" aria-expanded={designOpen} disabled={busy} onClick={() => setDesignOpen(true)} aria-label={`${t("content.design.title")}: ${designLabel(design)}`}>
                <Icon name="carousel" className="h-4 w-4 text-muted" /><span className="text-muted">{t("content.design.title")}</span><strong className="max-w-[9rem] truncate">{designLabel(design)}</strong>
              </button>
            )}
            {!planMode && <PillSelect icon="post" label={t("content.home.formatLabel")} prefix={t("content.home.format")} value="4:5" onChange={() => undefined} disabled={busy}
              options={FORMATS.map((f) => ({ value: f, label: formatName()[f], disabled: f !== "4:5" }))} />}
          </div>
          <button type="submit" className="btn-primary min-h-[44px] shrink-0 gap-1.5 px-4" title={planMode ? t("content.home.planShortcut") : t("content.home.shortcut")} disabled={busy || (planMode && Boolean(planReason))}>
            <span>{uploading ? t("content.home.uploading", { done: uploading.done, total: uploading.total }) : isNavigating ? t("content.home.opening") : planMode ? planReason || t("content.home.planSubmit") : t("content.home.openStudio")}</span>
            {!(planMode && planReason) && !busy && <Icon name="chevron" className="h-4 w-4" />}
          </button>
        </div>
      </form>
      {(busy || planMode || !p.aiReady) && <p className="text-micro text-muted" role={busy ? "status" : undefined}>{uploading ? t("content.home.uploading", { done: uploading.done, total: uploading.total }) : isNavigating ? t("content.home.opening") : planMode ? t("content.home.planNote") : t("content.home.draftNote")}</p>}

      {!planMode && !text.trim() && (
        <div role="group" aria-label={t("content.home.startersHint")} className="space-y-1.5">
          <p className="flex items-center gap-1.5 text-small text-muted"><Icon name="spark" className="h-3.5 w-3.5" />{t("content.home.startersHint")}</p>
          <div className="flex flex-wrap gap-1.5">
            {starters.map((s) => <button key={s.label} type="button" className="chip-btn min-h-[36px] rounded-full border border-field-line bg-white px-3 text-small hover:bg-stone-2"
              onClick={() => { setText(s.text); setError(null); requestAnimationFrame(() => { const el = field.current; if (el) { el.focus(); el.setSelectionRange(s.text.length, s.text.length); } }); }}>{s.label}</button>)}
            {p.flags.trends && <button type="button" className="chip-btn min-h-[36px] rounded-full border border-field-line bg-white px-3 text-small font-semibold text-primary hover:bg-stone-2" onClick={openTrends}>{t("content.home.trendIdeas")}</button>}
          </div>
        </div>
      )}
      {!planMode && best.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t("content.home.repeatBest")} data-repeat-best>
          {best.slice(0, 3).map((b) => <li key={b.id}><button type="button" disabled={busy} onClick={() => repeatBest(b.request)} title={b.request.length > 160 ? `${b.request.slice(0, 160)}…` : b.request}
            className="chip-btn min-h-[36px] rounded-full border border-field-line bg-white px-3 text-small hover:bg-stone-2"><span className="text-muted">{t("content.home.repeatBest")}:</span> {b.title.length > 38 ? `${b.title.slice(0, 38)}…` : b.title}</button></li>)}
        </ul>
      )}

      {!planMode && carouselReady && (
        <Addons id="home-addons" open={fold} onToggle={setFold} tab={tab} setTab={setTab} chips={chips} ui={ui}
          preset={preset} onPreset={(id) => toggle<StylePresetId>(preset === "auto" ? null : preset, id, (v) => setPreset(v ?? "auto"))} colors={p.colors[business]}
          occasions={occasions} occasionId={occasionId} onOccasion={(id) => toggle(occasionId, id, setOccasionId)}
          best={best} onBest={applyBest}
          trendsOn={p.flags.trends} trendData={trendData} trendsFailed={trendsFailed} asked={asked}
          trend={trend} onTrend={(pick) => { setTrend((cur) => (cur?.id === pick.id ? null : pick)); setError(null); }}
          query={query} onQuery={(q) => { setQuery((cur) => (cur === q ? null : q)); setError(null); }} />
      )}

      {designOpen && <DesignDialog value={design} templates={p.templates} onClose={() => setDesignOpen(false)} onPick={pickDesign} label={designLabel} />}
    </section>
  );
}

function templateLabel(id: string): string {
  const key: Record<string, string> = {
    editorial: "content.design.tplEditorial", "split-panel": "content.design.tplSplitPanel", "float-card": "content.design.tplFloatCard",
    minimal: "content.design.tplMinimal", pop: "content.design.tplPop", "gallery-frame": "content.design.tplGalleryFrame",
    steps: "content.design.tplSteps", "dark-premium": "content.design.tplDarkPremium", aurora: "content.design.tplAurora",
  };
  return key[id] ? t(key[id]!) : id;
}

/** The «Дизайн» pill's chooser (SA DesignPill → gallery): Авто, the brand style, each template. The choice is kept per business. */
function DesignDialog({ value, templates, onClose, onPick, label }: { value: string; templates: string[]; onClose: () => void; onPick: (v: string) => void; label: (v: string) => string }) {
  const list = ["auto", "style", ...templates];
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = rovingIndex(e.key, i, list.length);
    if (next === null) return;
    e.preventDefault(); refs.current[next]?.focus();
  };
  return (
    <Dialog open onClose={onClose} title={t("content.design.pickLabel")} description={t("content.home.designHint")}>
      <div role="radiogroup" aria-label={t("content.design.pickLabel")} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((id, i) => (
          <button key={id} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={value === id} tabIndex={value === id || (!list.includes(value) && i === 0) ? 0 : -1} data-autofocus={value === id ? "" : undefined}
            onKeyDown={(e) => onKey(e, i)} onClick={() => onPick(id)}
            className={clsx("min-h-[56px] rounded-xl border p-2.5 text-left text-small font-semibold", value === id ? "border-primary bg-primary/10" : "border-line bg-white hover:bg-stone-2")}>{label(id)}</button>
        ))}
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ add-ons (SA create-prompt «Добавьте к запросу»)

/** SA style-gallery.ts: three mini slides per goal, drawn in the business's colours (neutral when none are set). */
const STYLE_FRAMES: Record<Exclude<StylePresetId, "auto">, string[][]> = {
  sale: [["image", "title"], ["card", "lines"], ["title", "cta"]],
  brand: [["image", "title"], ["image"], ["title", "cta"]],
  education: [["title", "lines"], ["num", "title", "lines"], ["num", "title", "lines"]],
  inspiration: [["image", "title"], ["image", "lines"], ["image", "lines"]],
  comparison: [["title", "lines"], ["card", "card"], ["title", "cta"]],
  news: [["title", "image"], ["card", "lines"], ["title", "cta"]],
};
const isHex = (c: string) => /^#[0-9a-f]{6}$/iu.test(c);
const luminance = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
export function galleryPalette(colors: string[] | undefined) {
  const valid = (colors ?? []).filter(isHex);
  const bg = valid[0] ?? "#e9e9e9";
  const text = luminance(bg) > 0.45 ? "#111111" : "#ffffff";
  const accent = valid.find((c) => c.toLowerCase() !== bg.toLowerCase() && Math.abs(luminance(c) - luminance(bg)) > 0.15) ?? text;
  return { bg, text, accent, branded: valid.length > 0 };
}
function Shape({ kind, accent }: { kind: string; accent: string }) {
  if (kind === "image") return <i className="block min-h-[12px] flex-1 rounded-sm opacity-45" style={{ background: `linear-gradient(135deg, ${accent}, currentColor)` }} />;
  if (kind === "title") return <i className="block h-[5px] w-4/5 rounded-sm bg-current" />;
  if (kind === "lines") return <i className="block h-[7px] rounded-sm opacity-60" style={{ background: "repeating-linear-gradient(currentColor 0 1.5px, transparent 1.5px 4px)" }} />;
  if (kind === "card") return <i className="block min-h-[10px] flex-1 rounded-sm" style={{ border: `1.5px solid ${accent}` }} />;
  if (kind === "cta") return <i className="block h-[6px] w-[55%] rounded" style={{ background: accent }} />;
  return <i className="block h-2 w-2 rounded-full" style={{ background: accent }} />;
}

type AddonsProps = {
  id: string; open: boolean; onToggle: (v: boolean) => void; tab: Tab; setTab: (t: Tab) => void; chips: { key: string; kind: string; label: string; clear: () => void }[]; ui: "ru" | "lv";
  preset: StylePresetId; onPreset: (id: StylePresetId) => void; colors?: string[];
  occasions: UpcomingOccasion[]; occasionId: string | null; onOccasion: (id: string) => void;
  best: Best[]; onBest: (request: string) => void;
  trendsOn: boolean; trendData: { cards: Card[]; niche: Card[]; videos: Video[]; manual: Manual[]; keywords: string[] } | null; trendsFailed: boolean; asked: { word: string; items: string[] }[] | null;
  trend: TrendPick | null; onTrend: (p: TrendPick & { niche?: boolean }) => void; query: string | null; onQuery: (q: string) => void;
};

function Addons(a: AddonsProps) {
  const palette = useMemo(() => galleryPalette(a.colors), [a.colors]);
  const tabs: { id: Tab; label: string; count: number; show: boolean }[] = [
    { id: "style", label: t("content.home.tabGoal"), count: a.preset !== "auto" ? 1 : 0, show: true },
    { id: "occasion", label: t("content.home.tabOccasion"), count: a.occasionId ? 1 : 0, show: a.occasions.length > 0 },
    { id: "best", label: t("content.home.tabBest"), count: 0, show: a.best.length > 0 },
    { id: "niche", label: t("content.home.tabNiche"), count: a.query ? 1 : 0, show: a.trendsOn },
    { id: "trend", label: t("content.home.tabTrend"), count: a.trend ? 1 : 0, show: a.trendsOn },
  ];
  const shown = tabs.filter((x) => x.show);
  const visible = shown.find((x) => x.id === a.tab)?.id ?? "style";
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = rovingIndex(e.key, shown.findIndex((x) => x.id === visible), shown.length);
    if (next === null) return;
    e.preventDefault(); a.setTab(shown[next]!.id);
    requestAnimationFrame(() => document.getElementById(`addon-tab-${shown[next]!.id}`)?.focus());
  };
  const dm = new Intl.DateTimeFormat(intlLocale(), { day: "numeric", month: "long", timeZone: "UTC" });
  const when = (d: number) => (d === 0 ? t("content.home.today") : d === 1 ? t("content.home.tomorrow") : t("content.home.inDays", { n: d }));
  const card = "flex h-full w-full flex-col items-start gap-1 rounded-xl border p-2.5 text-left";
  const on = (x: boolean) => (x ? "border-primary bg-primary/10 ring-1 ring-primary" : "border-line bg-white hover:border-ink");
  const trendList = (items: (TrendPick & { meta: string; niche?: boolean })[]) => (
    <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{items.map((it) => (
      <li key={`${it.kind}-${it.id}`} className="space-y-1">
        <button type="button" aria-pressed={a.trend?.id === it.id} onClick={() => a.onTrend(it)} className={clsx(card, on(a.trend?.id === it.id))}>
          <b className="text-small leading-snug">{it.title}</b><small className="text-micro text-muted">{it.meta}</small>
        </button>
        {it.url && it.url.startsWith("http") && <a href={it.url} target="_blank" rel="noopener noreferrer" className="link text-micro">{t("content.home.openSource")}</a>}
      </li>
    ))}</ul>
  );
  const host = (u: string | null | undefined) => safe(() => (u ? new URL(u).hostname.replace(/^www\./u, "") : ""), "");
  const fromCard = (c: Card, niche = false) => ({ id: c.id, kind: "card" as const, title: c.title, url: c.sourceUrl ?? null, niche, meta: [host(c.sourceUrl), c.observedAt ? dm.format(new Date(c.observedAt)) : ""].filter(Boolean).join(" · ") });
  const d = a.trendData;
  const hint = visible === "style" ? `${t("content.home.goalHint")}${palette.branded ? "" : ` ${t("content.home.neutral")}`}` : visible === "occasion" ? t("content.home.occasionHint") : visible === "niche" ? t("content.home.nicheHint") : visible === "best" ? t("content.home.bestHint") : t("content.home.trendsHint");

  return (
    <details id={a.id} open={a.open} onToggle={(e) => a.onToggle(e.currentTarget.open)} className="card p-3 sm:p-4">
      <summary className="flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5">
        <b className="text-body">{t("content.home.addTitle")}</b><span className="text-small text-muted">{t("content.home.combine")}</span>
        {a.chips.length > 0 && <i aria-hidden className="ml-auto rounded-full bg-primary px-2 text-micro font-bold not-italic text-white">{a.chips.length}</i>}
      </summary>
      <div className="mt-2 space-y-3">
        {a.chips.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("content.home.chosen")}>
            {a.chips.map((c) => <li key={c.key}><button type="button" onClick={c.clear} aria-label={t("content.home.removeChip", { kind: c.kind, label: c.label })}
              className="chip-btn inline-flex min-h-[36px] items-center gap-1 rounded-full border border-primary bg-primary/10 px-3 text-small"><span className="text-muted">{c.kind}:</span> {c.label} <Icon name="x" className="h-3.5 w-3.5" /></button></li>)}
          </ul>
        )}
        <div role="tablist" aria-label={t("content.home.addTitle")} onKeyDown={onTabKey} className="flex gap-1 overflow-x-auto border-b border-line">
          {shown.map((x) => (
            <button key={x.id} id={`addon-tab-${x.id}`} type="button" role="tab" aria-selected={visible === x.id} aria-controls="addon-panel" tabIndex={visible === x.id ? 0 : -1} onClick={() => a.setTab(x.id)}
              className={clsx("-mb-px inline-flex min-h-[40px] items-center gap-1 whitespace-nowrap border-b-2 px-3 text-small font-semibold", visible === x.id ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>
              {x.label}{x.count > 0 && <i aria-hidden className="rounded-full bg-primary px-1.5 text-micro not-italic text-white">{x.count}</i>}
            </button>
          ))}
        </div>
        {a.trendsFailed && <p role="status" className="text-small text-muted">{t("content.home.trendsUnavailable")}</p>}
        <div id="addon-panel" role="tabpanel" aria-labelledby={`addon-tab-${visible}`} className="space-y-2">
          <p className="text-small text-muted">{hint}</p>
          {visible === "style" && (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{(Object.keys(STYLE_FRAMES) as Exclude<StylePresetId, "auto">[]).map((id) => (
              <li key={id}><button type="button" aria-pressed={a.preset === id} title={STYLE_PRESETS[id].hint[a.ui]} onClick={() => a.onPreset(id)} className={clsx(card, on(a.preset === id))}>
                <span aria-hidden className="grid w-full grid-cols-3 gap-1">{STYLE_FRAMES[id].map((shapes, n) => (
                  <span key={n} className="flex aspect-[4/5] flex-col justify-end gap-[3px] overflow-hidden rounded border border-line p-1" style={{ background: palette.bg, color: palette.text }}>{shapes.map((s, k) => <Shape key={k} kind={s} accent={palette.accent} />)}</span>
                ))}</span>
                <b className="text-small">{STYLE_PRESETS[id].label[a.ui]}</b>
              </button></li>
            ))}</ul>
          )}
          {visible === "occasion" && (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{a.occasions.map((o) => (
              <li key={o.id}><button type="button" aria-pressed={a.occasionId === o.id} onClick={() => a.onOccasion(o.id)} className={clsx(card, on(a.occasionId === o.id))}>
                <b className="text-small">{o.name[a.ui]}</b><small className="text-micro text-muted">{dm.format(o.date)} · {when(o.daysLeft)}</small>
                {o.prepare && <em className="rounded-full bg-primary px-2 text-micro font-bold not-italic text-white">{t("content.home.prepare")}</em>}
              </button></li>
            ))}</ul>
          )}
          {visible === "best" && (a.best.length
            ? <ul className="grid gap-2 sm:grid-cols-2">{a.best.map((b) => <li key={b.id}><button type="button" onClick={() => a.onBest(b.request)} title={t("content.home.bestUse")} className={clsx(card, on(false))}>
                <b className="text-small">{b.title}</b><span className="text-micro text-muted">{b.request.length > 140 ? `${b.request.slice(0, 140)}…` : b.request}</span></button></li>)}</ul>
            : <p className="text-small text-muted">{t("content.home.bestEmpty")}</p>)}
          {visible === "niche" && (!d ? <p role="status" className="text-small text-muted">{a.trendsFailed ? "" : "…"}</p> : !d.keywords.length
            ? <p className="text-small text-muted">{t("content.home.nicheNoWords")} <Link href="/content/trends" className="link">{t("content.home.nicheEdit")}</Link></p>
            : <>
                <p className="text-small text-muted"><b className="text-ink">{t("content.home.nicheWords")}:</b> {d.keywords.join(", ")} · <Link href="/content/trends" className="link">{t("content.home.nicheEdit")}</Link></p>
                <h4 className="text-small font-bold">{t("content.home.nicheAsked")}</h4>
                <p className="text-micro text-muted">{t("content.home.nicheAskedHint")}</p>
                {a.asked === null ? <p role="status" className="text-small text-muted">…</p> : a.asked.some((g) => g.items.length)
                  ? a.asked.filter((g) => g.items.length).map((g) => <div key={g.word} className="space-y-1"><b className="text-small">{g.word}</b>
                      <ul className="flex flex-wrap gap-1.5">{g.items.map((q) => <li key={q}><button type="button" aria-pressed={a.query === q} onClick={() => a.onQuery(q)}
                        className={clsx("chip-btn min-h-[32px] rounded-full border px-3 text-small", a.query === q ? "border-primary bg-primary/10" : "border-field-line bg-white hover:bg-stone-2")}>{q}</button></li>)}</ul></div>)
                  : <p className="text-small text-muted">{t("content.home.nicheAskedEmpty")}</p>}
                {d.niche.length > 0 && <><h4 className="text-small font-bold">{t("content.home.nicheCards")}</h4>{trendList(d.niche.slice(0, 8).map((c) => fromCard(c, true)))}</>}
              </>)}
          {visible === "trend" && (!d ? <p role="status" className="text-small text-muted">{a.trendsFailed ? "" : "…"}</p> : <>
            {d.manual.length > 0 && <><h4 className="text-small font-bold">{t("content.home.trendManual")}</h4>{trendList(d.manual.slice(0, 8).map((m) => ({ id: m.id, kind: "manual" as const, title: m.title, url: m.url, format: "topic", meta: [m.network, m.note ?? ""].filter(Boolean).join(" · ") })))}</>}
            {d.videos.length > 0 && <><h4 className="text-small font-bold">{t("content.home.trendVideo")}</h4><p className="text-micro text-muted">{t("content.home.trendVideoHint")}</p>
              {trendList(d.videos.slice(0, 6).map((v) => ({ id: v.id, kind: "video" as const, title: v.title, url: v.url, author: v.author ?? null, meta: [v.network, v.author ?? "", v.views ? t("content.home.views", { n: new Intl.NumberFormat(intlLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(v.views) }) : ""].filter(Boolean).join(" · ") })))}</>}
            {d.cards.length > 0 && <><h4 className="text-small font-bold">{t("content.home.trendSearch")}</h4>{trendList(d.cards.slice(0, 8).map((c) => fromCard(c)))}</>}
            {!d.manual.length && !d.videos.length && !d.cards.length && <p className="text-small text-muted">{t("content.home.trendsEmpty")} <Link href="/content/trends" className="link">{t("content.home.openTrends")}</Link></p>}
          </>)}
        </div>
      </div>
    </details>
  );
}

// ------------------------------------------------------------------ «Ваша работа» + «Ближайшие публикации» + «Недавние материалы»

type OverviewState = { kind: "loading" } | { kind: "error" } | { kind: "loaded"; data: ContentOverview };
export type HomeBoardProps = { scope: Biz | "all"; flags: { library: boolean; queue: boolean; plan: boolean } };

const statusText = (): Record<string, string> => ({
  draft: t("content.home.statusDraft"), generating: t("content.home.statusGenerating"), ready: t("content.home.statusReady"), pending_approval: t("content.home.statusReview"),
  approved: t("content.home.statusApproved"), scheduled: t("content.home.statusScheduled"), publishing: t("content.home.statusPublishing"), published: t("content.home.statusPublished"),
  failed: t("content.home.statusFailed"), rejected: t("content.home.statusRejected"),
});
const statusLabel = (s: string) => statusText()[s] ?? t("content.home.statusOther");

export function HomeBoard({ scope, flags }: HomeBoardProps) {
  const [state, setState] = useState<OverviewState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    const timer = window.setTimeout(() => { ctl.abort(); setState({ kind: "error" }); }, 20_000);
    fetch(`/api/content/overview?business=${scope}`, { signal: ctl.signal, cache: "no-store" })
      .then(async (r) => { if (!r.ok) throw new Error("OVERVIEW"); const data = (await r.json()) as ContentOverview; if (!ctl.signal.aborted) setState({ kind: "loaded", data }); })
      .catch(() => { if (!ctl.signal.aborted) setState({ kind: "error" }); })
      .finally(() => window.clearTimeout(timer));
    return () => { ctl.abort(); window.clearTimeout(timer); };
  }, [scope, attempt]);
  const retry = useCallback(() => { setState({ kind: "loading" }); setAttempt((n) => n + 1); }, []);
  // A brand-new start has nothing to put on the board yet (SA `freshWorkspace`).
  const fresh = state.kind === "loaded" && !state.data.recent.length && !state.data.reviewCount && !state.data.ideaCount && !state.data.scheduledCount;
  if (fresh) return null;
  const lib = (status?: string) => (flags.library ? `/content/library${status ? `?status=${status}` : ""}` : "/content/plan?view=calendar");
  const links = {
    review: flags.library ? lib("pending_approval") : "/decisions",
    ideas: flags.plan ? "/content/plan" : "/content/plan?view=calendar",
    scheduled: lib("scheduled"),
    published: flags.queue ? "/content/queue" : lib("published"),
    all: lib(),
  };
  return (
    <div className="space-y-4" data-testid="home-board">
      <Workboard state={state} links={links} onRetry={retry} />
      <ActivityGrid state={state} links={links} />
    </div>
  );
}

export function Workboard({ state, links, onRetry }: { state: OverviewState; links: Record<"review" | "ideas" | "scheduled" | "published", string>; onRetry: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null), retryRef = useRef<HTMLButtonElement>(null), restore = useRef(false);
  useEffect(() => {
    if (!restore.current || state.kind === "loading") return;
    restore.current = false;
    if (state.kind === "loaded") headingRef.current?.focus(); else retryRef.current?.focus();
  }, [state.kind]);
  const data = state.kind === "loaded" ? state.data : null;
  const metric = (href: string, label: string, value: number, hint: ReactNode, aria: string) => (
    <Link href={href} aria-label={aria} className="card flex min-h-[96px] flex-col justify-between gap-1 p-3 hover:bg-stone-2">
      <span className="text-small text-muted">{label}</span><strong className="num text-title">{value}</strong><small aria-hidden className="flex items-center gap-1 text-micro text-muted">{hint}</small>
    </Link>
  );
  return (
    <section aria-label={t("content.home.workboard")} className="space-y-2">
      <div className="flex items-end justify-between gap-2">
        <div><span className="flex items-center gap-1.5 text-micro font-semibold text-muted"><Icon name="calendar" className="h-4 w-4" />{t("content.home.workboard")}</span>
          <h2 ref={headingRef} tabIndex={-1} className="h2 mt-1">{t("content.home.yourWork")}</h2></div>
        {state.kind === "error" && <button ref={retryRef} type="button" className="btn-ghost min-h-[40px] px-3" onClick={() => { restore.current = true; onRetry(); }}>{t("content.home.retry")}</button>}
      </div>
      {state.kind === "loading" && <><p role="status" className="text-small text-muted">{t("content.home.loading")}</p><div aria-hidden className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2].map((i) => <span key={i} className="h-24 animate-pulse rounded-xl bg-stone-2" />)}</div></>}
      {state.kind === "error" && <p role="status" className="text-small text-muted">{t("content.home.overviewError")}</p>}
      {data && (() => {
        const { week, prevWeek } = data.published, diff = week - prevWeek;
        const delta = diff === 0 ? t("content.home.sameAsPrev") : `${diff > 0 ? "↑" : "↓"} ${Math.abs(diff)} ${t("content.home.vsPrevWeek")}`;
        const arrow = <Icon name="chevron" className="h-3 w-3" />;
        return (
          <div aria-label={t("content.home.workSummary")} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {metric(links.review, t("content.home.needsReview"), data.reviewCount, <>{t("content.home.reviewHint")} {arrow}</>, `${t("content.home.needsReview")}: ${data.reviewCount}. ${t("content.home.reviewHint")}`)}
            {metric(links.ideas, t("content.home.plannedIdeas"), data.ideaCount, <>{t("content.home.ideasHint")} {arrow}</>, `${t("content.home.plannedIdeas")}: ${data.ideaCount}. ${t("content.home.ideasHint")}`)}
            {metric(links.scheduled, t("content.home.scheduled"), data.scheduledCount, <>{t("content.home.scheduledHint")} {arrow}</>, `${t("content.home.scheduled")}: ${data.scheduledCount}. ${t("content.home.scheduledHint")}`)}
            {metric(links.published, t("content.home.publishedWeek"), week, <em data-trend={diff > 0 ? "up" : diff < 0 ? "down" : "flat"} className={clsx("not-italic", diff > 0 ? "text-ok-text" : diff < 0 ? "text-bad-text" : "text-muted")}>{delta}</em>, `${t("content.home.publishedWeek")}: ${week}. ${delta}`)}
          </div>
        );
      })()}
    </section>
  );
}

export function ActivityGrid({ state, links }: { state: OverviewState; links: Record<"scheduled" | "all" | "ideas", string> }) {
  if (state.kind === "loading") return <div aria-hidden className="grid gap-3 md:grid-cols-2"><span className="h-40 animate-pulse rounded-xl bg-stone-2" /><span className="h-40 animate-pulse rounded-xl bg-stone-2" /></div>;
  if (state.kind !== "loaded") return null;
  const data = state.data;
  const loc = intlLocale();
  const tile = new Intl.DateTimeFormat(loc, { weekday: "short", day: "2-digit", month: "short", timeZone: "Europe/Riga" });
  const short = new Intl.DateTimeFormat(loc, { day: "2-digit", month: "short", timeZone: "Europe/Riga" });
  const parts = (v: string) => { const o = Object.fromEntries(tile.formatToParts(new Date(v)).map((x) => [x.type, x.value])); return { weekday: (o.weekday ?? "").replace(/[.,]/gu, ""), day: o.day ?? "", month: (o.month ?? "").replace(/[.,]/gu, "") }; };
  const href = (id: string) => `/content/posts/${encodeURIComponent(id)}?returnTo=${encodeURIComponent("/")}`;
  const head = (icon: string, kicker: string, title: string, id: string, all: string, allLabel: string) => (
    <div className="flex items-start justify-between gap-2">
      <div><span className="flex items-center gap-1.5 text-micro font-semibold text-muted"><Icon name={icon} className="h-4 w-4" />{kicker}</span><h3 id={id} className="text-h">{title}</h3></div>
      <Link href={all} aria-label={allLabel} title={allLabel} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-stone-2"><Icon name="chevron" className="h-4 w-4" /></Link>
    </div>
  );
  const sub = (it: ContentOverview["upcoming"][number]) => `${BIZ_NAME[it.business]} · ${statusLabel(it.status)}`;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <section aria-labelledby="home-upcoming-title" className="card space-y-2 p-3 sm:p-4">
        {head("clock", t("content.home.nextUp"), t("content.home.upcomingTitle"), "home-upcoming-title", links.scheduled, t("content.home.allScheduled"))}
        {data.upcoming.length ? (
          <ul className="divide-y divide-line">{data.upcoming.map((it) => { const pr = parts(it.scheduledAt!); return (
            <li key={it.id}><Link href={href(it.id)} className="flex min-h-[56px] items-center gap-3 py-2 hover:bg-stone-2">
              <time dateTime={it.scheduledAt!} aria-label={tile.format(new Date(it.scheduledAt!))} className="flex w-12 shrink-0 flex-col items-center rounded-field border border-line bg-white py-1 leading-tight">
                <small className="text-micro text-muted">{pr.weekday}</small><strong className="num text-h">{pr.day}</strong><small className="text-micro text-muted">{pr.month}</small>
              </time>
              <span className="min-w-0 flex-1"><strong className="block truncate text-small">{it.title}</strong><small className="text-micro text-muted">{sub(it)}</small></span>
              <Icon name="chevron" className="h-4 w-4 shrink-0 text-muted" />
            </Link></li>); })}</ul>
        ) : <div className="space-y-1 text-small text-muted"><p>{t("content.home.noUpcoming")}</p><Link href={links.ideas} className="link">{t("content.home.openPlan")}</Link></div>}
      </section>
      <section aria-labelledby="home-recent-title" className="card space-y-2 p-3 sm:p-4">
        {head("image", t("content.home.recentLabel"), t("content.home.recentTitle"), "home-recent-title", links.all, t("content.home.allMaterials"))}
        {data.recent.length ? (
          <ul className="divide-y divide-line">{data.recent.map((it) => (
            <li key={it.id}><Link href={href(it.id)} className="flex min-h-[56px] items-center gap-3 py-2 hover:bg-stone-2">
              <Cover url={it.coverUrl} format={it.format} />
              <span className="min-w-0 flex-1"><strong className="block truncate text-small">{it.title}</strong><small className="text-micro text-muted">{sub(it)}</small></span>
              <time dateTime={it.updatedAt} className="num shrink-0 text-micro text-muted">{short.format(new Date(it.updatedAt))}</time>
              <Icon name="chevron" className="h-4 w-4 shrink-0 text-muted" />
            </Link></li>))}</ul>
        ) : <div className="space-y-1 text-small text-muted"><p>{t("content.home.noRecent")}</p><Link href={links.all} className="link">{t("content.home.openLibrary")}</Link></div>}
      </section>
    </div>
  );
}

/** SA DashboardCover: 52×65 cover with a fallback icon when the file cannot be loaded. */
function Cover({ url, format }: { url: string | null; format: string }) {
  const [bad, setBad] = useState(false);
  return <span aria-hidden className="flex h-[65px] w-[52px] shrink-0 items-center justify-center overflow-hidden rounded-chip bg-stone-2 text-muted">
    {url && !bad ? <img src={url} alt="" width={52} height={65} loading="lazy" onError={() => setBad(true)} className="h-full w-full object-cover" /> : <Icon name={format} className="h-4 w-4" />}
  </span>;
}
