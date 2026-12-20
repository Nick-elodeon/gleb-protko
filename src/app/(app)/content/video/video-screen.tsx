"use client";
/**
 * «Видео» — ОДИН экран вместо цепочки «старт → редактор → публикация» (клиент — не маркетолог, «дубовая» простота):
 *   1. сверху «Бросьте видео сюда» (файлы с этого устройства: видео и фото, несколько); кроме выбора бизнеса (если их несколько) — ничего;
 *   2. после загрузки (с процентами): одно видео → две крупные карточки «Титры» и «Монтаж»; несколько файлов или есть фото → «Монтаж»
 *      главный, «Титры к каждому» вторым. «Монтаж»: одно необязательное поле и «Сделать»; «Титры»: сразу «Сделать» (≤ 2 нажатия);
 *   3. ожидание: скелетон, настоящий этап и процент задачи, место в очереди; вкладку можно закрыть — задача на сервере, экран сам
 *      подхватывает её при возврате (`GET /api/video/job`); ошибка говорит, что случилось и что делать;
 *   4. готово — здесь же плеер и три кнопки: «Скачать», «Поправить» (старый редактор с этим проектом), «Выложить» (окно публикации).
 * Роли, стиль и язык — под свёрнутым «Дополнительно». Всё, что видно, — настоящее: этапы и проценты приходят от сервера.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { api, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";
import { probeVideoFile } from "@/lib/video-editor/client/media";
import { NEW_VIDEO_LIMITS, uploadPercent } from "@/lib/video-editor/new-video";
import { MONTAGE_PRESETS, composeMontageRequest } from "@/lib/montage/presets";
import type { VideoJobView } from "@/lib/video-editor/video-job";
import { adviceFor, aheadOf, defaultMode, JOBS_KEY, kindOfFile, knownStage, LAST_BIZ_KEY, mediaUrl, offerFor, pickBusiness, readStoredJobs, type AdviceKey, type JobMode, type ScreenKind, type StoredJob } from "@/lib/video-editor/video-screen";
import { PublishSheet } from "./publish-sheet";
import { BrandStylePreview, useBrandCard } from "@/components/content/brand-style-card";
import { summaryOf, type StyleSummary } from "@/lib/content/brand-card";

type Lang = "lv" | "ru" | "en";
type BizId = "polar" | "homestory";
type Props = { businesses: Array<{ id: BizId; name: string }>; languages?: Record<string, Lang>; preferred?: JobMode | null;
  /** the brand style of each business in short (thumbnails of the style chips); the full pack opens in the card on a tap */
  styles?: Partial<Record<BizId, StyleSummary>> };

type Entry = { key: string; file: File; name: string; bytes: number; kind: ScreenKind; duration: number | null; state: "queued" | "up" | "done" | "err"; pct: number; error?: string; materialId?: string; assetId?: string };
type JobBody = Record<string, unknown>;
type JobRow = StoredJob & { view?: VideoJobView; failed?: string; body?: JobBody; offline?: boolean };

const MAX_FILES = 20;
const POLL_MS = 2000;
let seq = 0;
const nextKey = () => `f-${Date.now().toString(36)}-${(seq++).toString(36)}`;
const store = () => (typeof localStorage === "undefined" ? null : localStorage);
const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes("Files");

function adviceText(k: AdviceKey): string {
  switch (k) {
    case "lost": return t("video.screen.err.lost");
    case "noSpeech": return t("video.screen.err.noSpeech");
    case "noSound": return t("video.screen.err.noSound");
    case "time": return t("video.screen.err.time");
    case "restart": return t("video.screen.err.restart");
    case "busy": return t("video.screen.err.busy");
    case "long": return t("video.screen.err.long");
    case "forbidden": return t("video.screen.err.forbidden");
    default: return t("video.screen.err.generic");
  }
}
function stageText(s: string | undefined): string {
  switch (knownStage(s)) {
    case "queued": return t("video.screen.work.stage.queued");
    case "speech": return t("video.screen.work.stage.speech");
    case "choose": return t("video.screen.work.stage.choose");
    case "render": return t("video.screen.work.stage.render");
    case "save": return t("video.screen.work.stage.save");
    case "plaques": return t("video.screen.work.stage.plaques");
    default: return t("video.screen.work.stage.prepare");
  }
}
const langName = (l: Lang) => (l === "ru" ? t("video.screen.lang.ru") : l === "lv" ? t("video.screen.lang.lv") : t("video.screen.lang.en"));

export function VideoScreen({ businesses, languages, preferred = null, styles: stylesProp }: Props) {
  const router = useRouter();
  const [styles, setStyles] = useState(stylesProp ?? {});
  const card = useBrandCard({ businessName: (b) => businesses.find((x) => x.id === b)?.name, onSaved: (b, pack) => { setStyles((x) => ({ ...x, [b]: summaryOf(pack) })); router.refresh(); } });
  const pickInput = useRef<HTMLInputElement>(null);
  const [business, setBusiness] = useState<BizId>(businesses[0].id);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  const [picked, setMode] = useState<JobMode | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [speech, setSpeech] = useState<Lang | "auto">("auto");
  const [capLang, setCapLang] = useState<Lang>("ru");
  const [mainKey, setMainKey] = useState("");
  const [styleId, setStyleId] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [startErr, setStartErr] = useState("");
  const [starting, setStarting] = useState(false);
  const [publishFor, setPublishFor] = useState<string | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const [fixErr, setFixErr] = useState("");
  const [restored, setRestored] = useState(false);
  const entriesRef = useRef<Entry[]>([]);
  entriesRef.current = entries;
  const uploading = useRef(false);
  const businessRef = useRef(business);
  businessRef.current = business;

  const patchEntry = (key: string, p: Partial<Entry>) => setEntries((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));

  // ---- the business: the last one used, else the first; the brand's language is the default of the captions
  useEffect(() => {
    const b = pickBusiness(businesses.map((x) => x.id), store()?.getItem(LAST_BIZ_KEY));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only storage, once on mount
    if (b) { setBusiness(b); setCapLang(languages?.[b] ?? "ru"); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  const chooseBusiness = (b: BizId) => { setBusiness(b); setCapLang(languages?.[b] ?? "ru"); try { store()?.setItem(LAST_BIZ_KEY, b); } catch { /* private mode */ } };

  // ---- coming back: the jobs this browser started (≤ 3 h) and the one running for the person on any device
  useEffect(() => {
    let live = true;
    const mine = readStoredJobs(store()?.getItem(JOBS_KEY));
    void (async () => {
      const rows: JobRow[] = mine.map((j) => ({ ...j }));
      const open = await api<{ jobId: string | null }>("/api/video/job?open=1").catch(() => ({ jobId: null }));
      if (open.jobId && !rows.some((r) => r.id === open.jobId)) {
        const v = await api<VideoJobView>(`/api/video/job?job=${open.jobId}`).catch(() => null);
        if (v) rows.push({ id: open.jobId, mode: v.mode, business: businesses[0].id, name: "", at: Date.now() - v.elapsedSec * 1000, view: v });
      }
      if (live) { setJobs(rows); setRestored(true); }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  useEffect(() => {
    if (!restored) return;
    try { store()?.setItem(JOBS_KEY, JSON.stringify(jobs.map(({ id, mode: m, business: b, name, at, sourceAssetId }) => ({ id, mode: m, business: b, name, at, ...(sourceAssetId ? { sourceAssetId } : {}) })))); } catch { /* full or private */ }
  }, [jobs, restored]);

  const jobsRef = useRef<JobRow[]>([]);
  jobsRef.current = jobs;
  // ---- follow the running jobs: the server's own stage and percent
  const live = jobs.some((j) => !j.failed && j.view?.status !== "done" && j.view?.status !== "failed");
  useEffect(() => {
    if (!live) return;
    let stop = false;
    const tick = async () => {
      const current = jobsRef.current.filter((j) => !j.failed && j.view?.status !== "done" && j.view?.status !== "failed");
      await Promise.all(current.map(async (j) => {
        try {
          const v = await api<VideoJobView>(`/api/video/job?job=${j.id}`);
          if (!stop) setJobs((xs) => xs.map((x) => (x.id === j.id ? { ...x, view: v, offline: false } : x)));
        } catch (e) {
          const status = (e as { status?: number }).status;
          // a job the server does not know (restart, too old) ends here with the server's own words; a lost connection only waits
          if (!stop) setJobs((xs) => xs.map((x) => (x.id === j.id ? (status === 404 ? { ...x, failed: errorMessage(e) } : { ...x, offline: true }) : x)));
        }
      }));
    };
    void tick();
    const id = setInterval(() => { if (!stop) void tick(); }, POLL_MS);
    return () => { stop = true; clearInterval(id); };
  }, [live]);

  // ---- files: check, probe the length, upload to «Материалы» at once with the real percent
  const add = useCallback(async (list: FileList | File[]) => {
    const chosen = Array.from(list);
    const bad: string[] = [];
    const fresh: Entry[] = [];
    for (const f of chosen) {
      const kind = kindOfFile(f);
      if (!kind) { bad.push(t("video.screen.bad.type", { name: f.name })); continue; }
      if (f.size <= 0) { bad.push(t("video.screen.bad.empty", { name: f.name })); continue; }
      if (f.size > NEW_VIDEO_LIMITS.maxUploadBytes) { bad.push(t("video.screen.bad.big", { name: f.name, gb: NEW_VIDEO_LIMITS.maxUploadBytes / 1024 ** 3 })); continue; }
      let duration: number | null = null;
      if (kind === "video") {
        try { duration = (await probeVideoFile(f)).duration; } catch { bad.push(t("video.screen.bad.read", { name: f.name })); continue; }
        if (duration > NEW_VIDEO_LIMITS.maxClipSec + 0.05) { bad.push(t("video.screen.bad.long", { name: f.name, min: NEW_VIDEO_LIMITS.maxClipSec / 60 })); continue; }
      }
      fresh.push({ key: nextKey(), file: f, name: f.name, bytes: f.size, kind, duration, state: "queued", pct: 0 });
    }
    const room = Math.max(0, MAX_FILES - entriesRef.current.length);
    if (fresh.length > room) bad.push(t("video.screen.bad.many", { n: MAX_FILES }));
    setProblems(bad);
    if (fresh.length) { setEntries((xs) => [...xs, ...fresh.slice(0, room)]); setMode(null); setStartErr(""); }
  }, []);

  const runUploads = useCallback(async () => {
    if (uploading.current) return;
    uploading.current = true;
    try {
      const { uploadFile } = await import("@/components/marketing/pool-uploader");
      for (;;) {
        const next = entriesRef.current.find((e) => e.state === "queued");
        if (!next) break;
        patchEntry(next.key, { state: "up", pct: 0, error: undefined });
        try {
          const u = await uploadFile(next.file, businessRef.current, (pct) => patchEntry(next.key, { pct }));
          if (!u.assetId) throw new Error(t("video.screen.bad.read", { name: next.name }));
          patchEntry(next.key, { state: "done", pct: 100, materialId: u.materialId, assetId: u.assetId });
        } catch (e) { patchEntry(next.key, { state: "err", error: errorMessage(e) }); }
      }
    } finally { uploading.current = false; }
  }, []);
  useEffect(() => { if (entries.some((e) => e.state === "queued")) void runUploads(); }, [entries, runUploads]);

  // a file dropped anywhere on the page lands here
  useEffect(() => {
    const over = (e: DragEvent) => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); setDrag(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDrag(false); };
    const drop = (e: DragEvent) => { if (e.defaultPrevented || !e.dataTransfer?.files.length) return; e.preventDefault(); setDrag(false); void add(e.dataTransfer.files); };
    window.addEventListener("dragover", over); window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
  }, [add]);

  const videos = entries.filter((e) => e.kind === "video");
  const photos = entries.filter((e) => e.kind === "photo");
  const allDone = entries.length > 0 && entries.every((e) => e.state === "done");
  const upIdx = entries.findIndex((e) => e.state === "up" || e.state === "queued");
  const offer = offerFor(entries, preferred);
  // one video: the main mode is chosen at once, so «Сделать титры» stands right under the file
  const mode: JobMode | null = picked ?? defaultMode(offer);
  const otherMode: JobMode = mode === "montage" ? "captions" : "montage";
  const hasJobs = jobs.length > 0;

  function reset() { setEntries([]); setMode(null); setBrief(""); setProblems([]); setStartErr(""); setStyleId(null); setMainKey(""); }
  const remove = (key: string) => setEntries((xs) => xs.filter((x) => x.key !== key));

  // ---- start: the server task of the existing «Видео» backend
  async function startJobs(bodies: Array<{ body: JobBody; mode: JobMode; name: string; sourceAssetId?: string }>) {
    setStarting(true); setStartErr("");
    try {
      if (bodies.some((b) => b.mode === "montage")) {
        // can the build answer at all (key, pause, budget)? — said before anything starts
        const ready = await api<{ ok: boolean; reason: string | null }>("/api/video/from-materials?ready=1").catch(() => ({ ok: true, reason: null }));
        if (!ready.ok) { setStartErr(ready.reason ?? t("video.screen.err.aiOff")); return; }
      }
      const rows: JobRow[] = [];
      for (const b of bodies) {
        const r = await api<{ jobId: string }>("/api/video/job", { method: "POST", body: b.body });
        rows.push({ id: r.jobId, mode: b.mode, business: b.body.business as BizId, name: b.name, at: Date.now(), body: b.body, ...(b.sourceAssetId ? { sourceAssetId: b.sourceAssetId } : {}) });
      }
      setJobs((xs) => [...xs.filter((x) => !rows.some((r) => r.id === x.id)), ...rows]);
      reset();
    } catch (e) { setStartErr(errorMessage(e)); }
    finally { setStarting(false); }
  }

  const speechPart = speech === "auto" ? {} : { speechLanguage: speech };
  function makeCaptions() {
    void startJobs(videos.filter((v) => v.materialId).map((v) => ({ mode: "captions" as const, name: v.name, sourceAssetId: v.assetId,
      body: { mode: "captions", business, materialId: v.materialId, ...speechPart } })));
  }
  function makeMontage() {
    const order = [...videos].sort((a, b) => (a.key === mainKey ? -1 : b.key === mainKey ? 1 : 0));
    const request = composeMontageRequest(brief.trim() || t("video.screen.defaultRequest"), styleId);
    void startJobs([{ mode: "montage", name: order.map((v) => v.name).join(", ").slice(0, 120),
      body: { mode: "montage", business, materialIds: order.map((v) => v.materialId), ...(mainKey ? { mainId: order[0].materialId } : {}), language: capLang, ...speechPart,
        ...(speech === "auto" ? { speechLanguageAuto: true } : {}), request, aiConsent: true, speechConsent: true } }]);
  }

  async function retry(j: JobRow) {
    if (!j.body) return;
    setJobs((xs) => xs.filter((x) => x.id !== j.id));
    await startJobs([{ body: j.body, mode: j.mode, name: j.name, sourceAssetId: j.sourceAssetId }]);
  }
  const dismiss = (id: string) => setJobs((xs) => xs.filter((x) => x.id !== id));

  // «Поправить»: the old editor with this project (a montage is one; a captioned video becomes one from its file)
  async function fix(j: JobRow) {
    const r = j.view?.result;
    if (!r) return;
    setFixing(j.id); setFixErr("");
    try {
      if (r.projectId) { router.push(`/content/video/${r.projectId}`); return; }
      const p = await api<{ id: string; url: string }>("/api/video/projects", { method: "POST", body: { business: j.business, fromAsset: r.assetId, captionsOnly: true } });
      router.push(p.url);
    } catch (e) { setFixErr(t("video.screen.done.fixFailed", { why: errorMessage(e) })); setFixing(null); }
  }

  const pubJob = jobs.find((j) => j.id === publishFor);
  const mainOptions = useMemo(() => videos.filter((v) => v.materialId), [videos]);

  return (
    <div className="mx-auto w-full max-w-[760px] space-y-6" data-testid="video-screen">
      <header>
        <h1 className="h1">{t("video.screen.title")}</h1>
        <p className="sub mt-1">{t("video.screen.lead")}</p>
      </header>

      {businesses.length > 1 && !hasJobs && (entries.length === 0 ? (
        <div role="radiogroup" aria-label={t("video.screen.biz.label")} className="flex flex-wrap gap-2" data-testid="video-biz">
          {businesses.map((b) => (
            <button key={b.id} type="button" role="radio" aria-checked={business === b.id}
              onClick={() => chooseBusiness(b.id)} data-testid={`video-biz-${b.id}`}
              className={clsx("min-h-[48px] rounded-full border px-5 text-body font-semibold", business === b.id ? "border-primary bg-primary text-white" : "border-line bg-white text-ink")}>
              {b.name}
            </button>
          ))}
        </div>
      ) : (
        // the files already live in this business's «Материалы»: it cannot change without losing them
        <p className="text-body text-muted" data-testid="video-biz-fixed">{t("video.screen.biz.for", { name: businesses.find((b) => b.id === business)?.name ?? "" })}</p>
      ))}

      {/* 1. the drop zone */}
      {!hasJobs && (
        <section>
          <input ref={pickInput} type="file" multiple accept="video/*,image/*,.mp4,.mov,.m4v,.webm" className="sr-only" data-testid="video-input" tabIndex={-1}
            onChange={(e) => { if (e.target.files?.length) void add(e.target.files); e.target.value = ""; }} />
          {entries.length === 0 ? (
            <button type="button" onClick={() => pickInput.current?.click()} data-testid="video-drop"
              className={clsx("flex min-h-[260px] w-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors",
                drag ? "border-primary bg-primary/10" : "border-primary/40 bg-primary/5 hover:bg-primary/10")}>
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-white"><Icon name="upload" className="h-8 w-8" /></span>
              <span className="text-h font-semibold text-ink">{drag ? t("video.screen.drop.over") : t("video.screen.drop.title")}</span>
              <span className="sub max-w-sm">{t("video.screen.drop.sub")}</span>
            </button>
          ) : (
            <ul className="card divide-y divide-line" data-testid="video-files">
              {entries.map((e) => (
                <li key={e.key} className="flex items-center gap-3 px-4 py-3" data-testid="video-file">
                  <Icon name={e.kind === "video" ? "reel" : "image"} className="h-5 w-5 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{e.name}</div>
                    <div className="text-small text-muted">
                      {e.state === "done" ? t("video.screen.up.done") : e.state === "err" ? <span className="text-bad-text">{t("video.screen.up.failed", { why: e.error ?? "" })}</span>
                        : e.state === "up" ? `${e.pct}%` : t("video.screen.up.wait")}
                    </div>
                    {e.state === "up" && <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone" role="progressbar" aria-valuenow={e.pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-primary transition-[width]" style={{ width: `${e.pct}%` }} /></div>}
                  </div>
                  {e.state === "err" && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => patchEntry(e.key, { state: "queued", error: undefined })}>{t("video.screen.up.retry")}</button>}
                  {e.state !== "up" && <button type="button" className="btn-quiet min-h-[44px] min-w-[44px]" aria-label={t("video.screen.up.remove", { name: e.name })} onClick={() => remove(e.key)}><Icon name="x" className="h-4 w-4" /></button>}
                </li>
              ))}
              <li className="px-4 py-3">
                <button type="button" className="btn-quiet min-h-[44px]" onClick={() => pickInput.current?.click()} data-testid="video-add-more">{t("video.screen.drop.more")}</button>
              </li>
            </ul>
          )}
          {upIdx >= 0 && <p className="mt-2 text-small text-muted" data-testid="video-upload-note">{t("video.screen.up.title", { i: Math.min(entries.length, upIdx + 1), n: entries.length })}. {t("video.screen.up.keepOpen")}
            {" "}<span className="font-semibold">{uploadPercent(entries.map((x) => x.bytes), Math.max(0, upIdx), entries[upIdx]?.pct ?? 0)}%</span></p>}
          {problems.length > 0 && <ul role="alert" className="mt-2 space-y-1 text-small text-bad-text" data-testid="video-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        </section>
      )}

      {/* 2. what to do */}
      {!hasJobs && allDone && (
        <section className="space-y-4" data-testid="video-choose" aria-live="polite">
          {offer.videos === 0 ? <p className="card p-4 text-body" data-testid="video-photo-only">{t("video.screen.photoOnly")}</p> : (
            <>
              {offer.layout === "multi" && (
                <>
                  <h2 className="h2">{t("video.screen.choose.multi")}</h2>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(offer.primary === "montage" ? (["montage", "captions"] as const) : (["captions", "montage"] as const)).map((m) => (
                      <ModeCard key={m} mode={m} multi best={m === "montage"} active={mode === m} onPick={() => setMode(m)} />
                    ))}
                  </div>
                </>
              )}
              {offer.photos > 0 && <p className="text-small text-muted" data-testid="video-photo-note">{t("video.screen.photoNote", { n: offer.photos })}</p>}

              {mode === "montage" && (
                <div className="card space-y-3 p-4" data-testid="video-montage-form">
                  <label htmlFor="video-brief" className="label">{t("video.screen.montage.label")}</label>
                  <input id="video-brief" className="input min-h-[48px]" maxLength={300} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={t("video.screen.montage.placeholder")} data-testid="video-brief" />
                  <p className="text-small text-muted">{t("video.screen.montage.hint")}</p>
                </div>
              )}

              {mode && (
                <button type="button" className="btn-primary min-h-[56px] w-full text-h" disabled={starting} data-testid="video-make"
                  onClick={() => (mode === "montage" ? makeMontage() : makeCaptions())}>
                  {mode === "captions" && videos.length > 1 ? t("video.screen.make.each", { n: videos.length }) : offer.layout === "single" ? (mode === "captions" ? t("video.screen.make.captions") : t("video.screen.make.montage")) : t("video.screen.make")}
                </button>
              )}
              {startErr && <ErrorBox message={startErr} advice={adviceText(adviceFor(startErr))} />}
              {offer.layout === "single" && mode && (
                <button type="button" className="link text-small font-semibold" onClick={() => setMode(otherMode)} data-testid={`video-switch-${otherMode}`}>
                  {otherMode === "montage" ? t("video.screen.switch.montage") : t("video.screen.switch.captions")}
                </button>
              )}

              {/* style and languages: collapsed, the defaults are enough (speech: auto, style: the business's) */}
              {mode && (
                <div className="card px-4 py-3" data-testid="video-settings">
                  <button type="button" className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left" aria-expanded={moreOpen} aria-controls="video-settings-body"
                    onClick={() => setMoreOpen((x) => !x)} data-testid="video-more-toggle">
                    <span className="min-w-0">
                      <span className="block font-semibold">{t("video.screen.settings")}</span>
                      <span className="block text-small text-muted" data-testid="video-settings-summary">
                        {t("video.screen.settings.summary", { speech: speech === "auto" ? t("video.screen.settings.auto") : langName(speech), style: (MONTAGE_PRESETS.find((p) => p.id === styleId)?.label ?? styles[business]?.label ?? t("video.screen.style.brand")) })}
                        {mode === "montage" ? t("video.screen.settings.summaryCaps", { lang: langName(capLang) }) : ""}
                      </span>
                    </span>
                    <Icon name="chevron" className={clsx("h-5 w-5 shrink-0 text-muted transition-transform", moreOpen ? "-rotate-90" : "rotate-90")} />
                  </button>
                  <div id="video-settings-body" hidden={!moreOpen} className="mt-3 space-y-4">
                    <StylePicker mode={mode} view={styles[business]} styleId={styleId} onPick={setStyleId} onOpen={() => card.show(business)} sample={brief} editor={card.element} editorOpen={card.open} />
                    <section data-testid="video-more" aria-label={t("video.screen.more")}>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label={t("video.screen.more.speech")}>
                          <select className="input min-h-[48px]" value={speech} onChange={(e) => setSpeech(e.target.value as Lang | "auto")}>
                            <option value="auto">{t("video.screen.more.auto")}</option>
                            {(["ru", "lv", "en"] as const).map((l) => <option key={l} value={l}>{langName(l)}</option>)}
                          </select>
                        </Field>
                        <Field label={t("video.screen.more.captions")}>
                          <select className="input min-h-[48px]" value={capLang} onChange={(e) => setCapLang(e.target.value as Lang)}>
                            {(["ru", "lv", "en"] as const).map((l) => <option key={l} value={l}>{langName(l)}</option>)}
                          </select>
                        </Field>
                        {mainOptions.length > 1 && (
                          <Field label={t("video.screen.more.main")}>
                            <select className="input min-h-[48px]" value={mainKey} onChange={(e) => setMainKey(e.target.value)}>
                              <option value="">{t("video.screen.more.mainAuto")}</option>
                              {mainOptions.map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}
                            </select>
                          </Field>
                        )}
                      </div>
                    </section>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* 3 + 4. the jobs: waiting with a skeleton, the answer, the finished reel */}
      {hasJobs && (
        <section className="space-y-5" data-testid="video-jobs">
          {jobs.map((j) => <JobCard key={j.id} job={j} canRetry={!!j.body && !starting} onRetry={() => void retry(j)} onDismiss={() => dismiss(j.id)}
            onFix={() => void fix(j)} fixing={fixing === j.id} onPublish={() => setPublishFor(j.id)} />)}
          {fixErr && <p role="alert" className="text-small text-bad-text">{fixErr}</p>}
          {startErr && <ErrorBox message={startErr} advice={adviceText(adviceFor(startErr))} />}
          {!live && <button type="button" className="btn-ghost min-h-[56px] w-full" onClick={() => setJobs([])} data-testid="video-another">{t("video.screen.done.another")}</button>}
        </section>
      )}

      {pubJob?.view?.result && (
        <PublishSheet open onClose={() => setPublishFor(null)} business={pubJob.business} assetId={pubJob.view.result.assetId}
          projectId={pubJob.view.result.projectId} sourceAssetId={pubJob.sourceAssetId} />
      )}
    </div>
  );
}

/**
 * «Стиль»: montage — chips (the brand style first + the presets), each with a thumbnail in the brand's colours and fonts; a tap picks, a tap on
 * the picked one (and the link under them) opens the brand style card. Captions — one line that opens the same card.
 */
export function StylePicker({ mode, view, styleId, onPick, onOpen, sample, editor, editorOpen }: { mode: JobMode; view?: StyleSummary; styleId: string | null; onPick: (id: string | null) => void; onOpen: () => void; sample: string; editor?: React.ReactNode; editorOpen?: boolean }) {
  const sel = MONTAGE_PRESETS.find((p) => p.id === styleId) ?? null;
  const open = (
    <button type="button" className="link text-small font-semibold" onClick={onOpen} aria-expanded={editorOpen ?? false} data-testid="video-style-open">{t("video.screen.style.open", { label: view?.label ?? t("video.screen.style.brand") })}</button>
  );
  if (mode === "captions") return <div className="card flex flex-wrap items-center gap-3 p-4" data-testid="video-style-captions">{view && <div className="w-12 shrink-0"><BrandStylePreview view={view} sample="Aa" compact /></div>}<div className="min-w-0 flex-1"><p className="text-body">{t("video.screen.style.captionsLine")}</p>{open}</div>{editor && <div className="w-full">{editor}</div>}</div>;
  return (
    <section className="card space-y-3 p-4" data-testid="video-styles" aria-label={t("video.screen.style.title")}>
      <div><h3 className="h2">{t("video.screen.style.title")}</h3><p className="text-small text-muted">{t("video.screen.style.sub")}</p></div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={t("video.screen.style.title")}>
        {MONTAGE_PRESETS.map((pr) => {
          const on = styleId === pr.id;
          return (
            <button key={pr.id} type="button" role="radio" aria-checked={on} data-testid={`video-style-${pr.id}`}
              onClick={() => (on ? onOpen() : onPick(pr.id))} title={on ? t("video.screen.style.tapOpen") : pr.label}
              className={clsx("flex min-h-[64px] items-center gap-2 rounded-xl border p-2 text-left", on ? "border-primary bg-primary/10" : "border-line bg-white hover:bg-stone-2")}>
              <span className="w-10 shrink-0">{view ? <BrandStylePreview view={view} sample={pr.id === "brand" ? "Aa" : pr.label.split(" ")[0] ?? "Aa"} compact /> : <span className="block h-12 rounded-lg bg-stone" aria-hidden="true" />}</span>
              <span className="min-w-0 text-small font-semibold leading-tight">{pr.label}</span>
            </button>
          );
        })}
      </div>
      <p className="text-small text-muted" data-testid="video-style-what">{sel ? t("video.screen.style.what", { text: sel.request.split(/(?<=[.!?])\s/u)[0] ?? "" }) : t("video.screen.style.none")}</p>
      <div className="flex flex-wrap items-center gap-3">{open}{sel && <button type="button" className="btn-quiet min-h-[40px] text-small" onClick={() => onPick(null)} data-testid="video-style-clear">{t("video.screen.style.clear")}</button>}</div>
      {editor}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="label">{label}</span>{children}</label>;
}

export function ModeCard({ mode, multi, best, active, onPick }: { mode: JobMode; multi: boolean; best: boolean; active: boolean; onPick: () => void }) {
  const title = mode === "montage" ? t("video.screen.card.montage") : multi ? t("video.screen.card.captionsEach") : t("video.screen.card.captions");
  const sub = mode === "montage" ? t("video.screen.card.montageSub") : multi ? t("video.screen.card.captionsEachSub") : t("video.screen.card.captionsSub");
  return (
    <button type="button" onClick={onPick} aria-pressed={active} data-testid={`video-card-${mode}`}
      className={clsx("flex min-h-[120px] flex-col items-start justify-center gap-1 rounded-2xl border-2 p-5 text-left transition-colors",
        active ? "border-primary bg-primary/10" : best ? "border-primary/50 bg-white hover:bg-primary/5" : "border-line bg-white hover:bg-stone")}>
      <span className="text-h font-semibold text-ink">{title}</span>
      <span className="text-body text-muted">{sub}</span>
      {best && <span className="chip mt-1 bg-primary/10 text-primary">{t("video.screen.card.best")}</span>}
    </button>
  );
}

function ErrorBox({ message, advice, children }: { message: string; advice: string; children?: React.ReactNode }) {
  return (
    <div role="alert" className="rounded-2xl border border-bad/30 bg-bad/5 p-4" data-testid="video-error">
      <div className="font-semibold text-bad-text">{t("video.screen.err.title")}</div>
      <p className="mt-1 text-body">{message}</p>
      <p className="mt-2 text-body font-semibold">{advice}</p>
      {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export function JobCard({ job, canRetry, onRetry, onDismiss, onFix, fixing, onPublish }: {
  job: JobRow; canRetry: boolean; onRetry: () => void; onDismiss: () => void; onFix: () => void; fixing: boolean; onPublish: () => void;
}) {
  const v = job.view;
  const failedText = job.failed ?? (v?.status === "failed" ? v.error ?? "" : null);
  if (failedText !== null) {
    return (
      <ErrorBox message={failedText} advice={adviceText(adviceFor(failedText))}>
        {canRetry && <button type="button" className="btn-primary min-h-[48px]" onClick={onRetry} data-testid="video-retry">{t("video.screen.err.retry")}</button>}
        <button type="button" className="btn-ghost min-h-[48px]" onClick={onDismiss} data-testid="video-dismiss">{t("video.screen.err.again")}</button>
      </ErrorBox>
    );
  }
  if (v?.status === "done" && v.result) {
    const r = v.result;
    const src = mediaUrl(r);
    return (
      <article className="card space-y-4 p-4 sm:p-5" data-testid="video-done">
        <div>
          <h2 className="h2">{t("video.screen.done.title")}</h2>
          <p className="sub">{r.words > 0 ? t("video.screen.done.metaWords", { sec: Math.round(r.seconds), words: r.words }) : t("video.screen.done.meta", { sec: Math.round(r.seconds) })}</p>
        </div>
        <video src={src} controls playsInline preload="metadata" aria-label={t("video.screen.done.player")} data-testid="video-player"
          className="mx-auto max-h-[70dvh] w-full max-w-[360px] rounded-xl bg-ink object-contain" />
        <div className="grid gap-3 sm:grid-cols-3">
          <a href={src} download className="btn-ghost min-h-[56px] text-body" data-testid="video-download">{t("video.screen.done.download")}</a>
          <button type="button" className="btn-ghost min-h-[56px] text-body" onClick={onFix} disabled={fixing} data-testid="video-fix">{fixing ? t("video.screen.done.fixing") : t("video.screen.done.fix")}</button>
          <button type="button" className="btn-primary min-h-[56px] text-body" onClick={onPublish} data-testid="video-publish">{t("video.screen.done.publish")}</button>
        </div>
      </article>
    );
  }
  // waiting: a skeleton of the reel and the server's own stage / percent / place in the line
  const queued = v?.status === "queued";
  const pct = Math.min(100, Math.max(0, v?.percent ?? 0));
  const ahead = aheadOf(v?.position);
  return (
    <article className="card p-4 sm:p-5" data-testid="video-working" aria-busy="true">
      <div className="flex gap-4">
        <div className="hidden aspect-[9/16] w-28 shrink-0 animate-pulse rounded-xl bg-stone sm:block" aria-hidden />
        <div className="min-w-0 flex-1 space-y-3">
          <h2 className="h2">{job.mode === "montage" ? t("video.screen.work.montage") : t("video.screen.work.captions")}</h2>
          {job.name && <p className="truncate text-small text-muted">{t("video.screen.file", { name: job.name })}</p>}
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-semibold" data-testid="video-stage">{v ? stageText(queued ? "queued" : v.stage) : t("video.screen.work.stage.prepare")}</span>
              {!queued && v && <span className="num text-body font-semibold" data-testid="video-percent">{t("video.screen.work.percent", { p: pct })}</span>}
            </div>
            <div className="mt-2 h-3 overflow-hidden rounded-full bg-stone" role="progressbar" aria-valuenow={queued ? undefined : pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("video.screen.work.captions")}>
              <div className={clsx("h-full rounded-full bg-primary transition-[width] duration-500", queued && "animate-pulse")} style={{ width: queued ? "100%" : `${pct}%`, opacity: queued ? 0.25 : 1 }} />
            </div>
          </div>
          {queued && <p className="text-body" data-testid="video-queue">{ahead === 0 ? t("video.screen.work.next") : t("video.screen.work.ahead", { n: ahead })}</p>}
          {job.offline && <p className="text-small text-warn-text" role="status">{t("video.screen.work.offline")}</p>}
          <p className="text-small text-muted">{t("video.screen.work.canClose")}</p>
        </div>
      </div>
    </article>
  );
}
