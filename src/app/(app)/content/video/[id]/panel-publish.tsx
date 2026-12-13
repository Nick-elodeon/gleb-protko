"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { exportErrorText, exportInserts, exportMontageMp4, type ExportProgress } from "@/lib/video-editor/client/export-mp4";
import { probeVideoFile } from "@/lib/video-editor/client/media";
import type { ManualPack } from "@/lib/video-editor/manual-pack";
import { VIDEO_LIMITS, exportMatchesPreview } from "@/lib/video-editor/limits";
import type { Ed } from "./ed";
import { STATUS_TEXT } from "@/components/ui";
import { MetaAudioPicker, type PickedAudio } from "@/components/content/meta-audio-picker";
import { t } from "@/i18n";
import { dipOutputSpans, mutedOutputSpans } from "@/lib/video-editor/timeline";
import { autoExportStep, downloadView, packRemarks } from "@/lib/video-editor/auto-export";

type ExportFile = { url: string; blob: Blob; version: number; width: number; height: number; seconds: number; expected: number; codec: string; warn: string };
type LinkInfo = { postId: string | null; posts: Array<{ id: string; brief: string; status: string; caption: string }>; metaAudio?: PickedAudio | null; postStatus?: string | null };

/** Where the finished reel went, in words: the project always; the post only when it was really replaced. */
function savedText(postId: string | null, pr: PostResult | null): string {
  if (!postId) return t("montage.editor.wp2.export.savedProject");
  if (!pr || pr.updated) return t("montage.editor.wp2.export.savedPost");
  if (pr.skipped === "locked") return t("montage.editor.wp2.export.savedLocked");
  if (pr.skipped === "changed") return t("montage.editor.wp2.export.savedChanged", { why: pr.error ?? "" });
  return t("montage.editor.wp2.export.savedPostKept");
}

/** `version`: the version of the file at `url`; `auto`: the running render was started by itself (every saved version gets its MP4) */
export type ExportState = { running: boolean; progress: number; url: string | null; seconds: number | null; bytes: number | null; error: string; uploading: boolean; saved: boolean; version: number | null; auto: boolean };
/** The post's video is replaced only after a question (H2/M1, 09.12): locked = never; ready / waiting / approved = explicit «Заменить в посте». */
const LOCKED = new Set(["scheduled", "publishing", "published"]);
const ASK = new Set(["ready", "pending_approval", "approved"]);
type PostResult = { updated: boolean; skipped?: "locked" | "asked" | "declined" | "changed"; error?: string };

export function PublishPanel({ ed, runSignal = 0, askSignal = 0, cancelSignal = 0, onState }: {
  ed: Ed; /** an automatic render (auto montage, «Скачать видео с титрами»): runs at once; a ready/approved post is never replaced by it */ runSignal?: number;
  /** «Экспорт» in the editor's top bar (the person's press): the linked post is asked about BEFORE the render */ askSignal?: number;
  /** the editor's auto-run dialog follows the render (SA render step and result screen) */ onState?: (s: ExportState) => void;
  /** «Остановить» in the auto-run dialog: each new value aborts a running render */ cancelSignal?: number;
}) {
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exp, setExp] = useState<ExportFile | null>(null);
  const current = exp;
  const [err, setErr] = useState("");
  const [uploading, setUploading] = useState(false);
  const [serverExport, setServerExport] = useState<{ version: number | null; has: boolean }>({ version: ed.project.exportedVersion, has: !!ed.project.exportAssetId });
  const abort = useRef<AbortController | null>(null);
  const [link, setLink] = useState<LinkInfo | null>(null);
  const [pack, setPack] = useState<ManualPack | null>(null);
  const [postPick, setPostPick] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkErr, setLinkErr] = useState("");
  const [audioBusy, setAudioBusy] = useState(false);

  const loadLink = useCallback(async () => {
    try { setLink(await api<LinkInfo>(`/api/video/projects/${ed.projectId}/link`)); } catch (e) { setErr(errorMessage(e)); }
    try { setPack((await api<{ pack: ManualPack }>(`/api/video/projects/${ed.projectId}/pack`)).pack); } catch { /* the pack is optional */ }
  }, [ed.projectId]);
  useEffect(() => { void loadLink(); }, [loadLink, serverExport.version, ed.savedVersion]);
  useEffect(() => () => { abort.current?.abort(); }, []);
  useEffect(() => () => { if (exp) URL.revokeObjectURL(exp.url); }, [exp]);

  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const runRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => { if (runSignal > 0) void runRef.current(); }, [runSignal]);
  const requestRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => { if (askSignal > 0) void requestRef.current(); }, [askSignal]);
  const [ask, setAsk] = useState<{ kind: "locked" | "replace"; status: string; postId: string } | null>(null);
  const [postResult, setPostResult] = useState<PostResult | null>(null);
  const [unscheduling, setUnscheduling] = useState(false);
  /** The person's export press: a linked post that is scheduled or already ready/approved is asked about before anything renders. */
  async function request() {
    if (progress || ask) return;
    let info = link;
    try { info = await api<LinkInfo>(`/api/video/projects/${ed.projectId}/link`); setLink(info); } catch { /* the last known state */ }
    const st = info?.postId ? info.postStatus ?? "" : "";
    if (info?.postId && LOCKED.has(st)) { setAsk({ kind: "locked", status: st, postId: info.postId }); return; }
    if (info?.postId && ASK.has(st)) { setAsk({ kind: "replace", status: st, postId: info.postId }); return; }
    void run(info?.postId ? true : undefined);
  }
  requestRef.current = request;
  /** «Снять с расписания» (the post's own safe path, PATCH unschedule: approved/scheduled → ready), then the export replaces its video */
  async function unscheduleAndRun(postId: string) {
    setUnscheduling(true); setErr("");
    try { await api(`/api/posts/${postId}`, { method: "PATCH", body: { action: "unschedule" } }); setAsk(null); void run(true); }
    catch (e) { setErr(errorMessage(e)); } finally { setUnscheduling(false); }
  }
  useEffect(() => { if (cancelSignal > 0) { abort.current?.abort(); setWaitFile(null); } }, [cancelSignal]);
  /**
   * The export asked while the server copy still downloads (owner 12.12: the player streams it, the render needs the whole file): it waits
   * with «Загружаю видео с сервера · N %» and starts by itself once the file and its sound are here. A download that stopped says so.
   */
  const [waitFile, setWaitFile] = useState<{ toPost?: boolean } | null>(null);
  const runLatest = useRef<(toPost?: boolean, auto?: boolean) => Promise<void>>(async () => undefined);
  useEffect(() => {
    if (!waitFile) return;
    if (ed.file && ed.audioState !== "working") { const w = waitFile; setWaitFile(null); void runLatest.current(w.toPost); }
    else if (!ed.file && !ed.sourceLoading) { setWaitFile(null); setErr(t("montage.ed.sourceExportFailed")); }
  }, [waitFile, ed.file, ed.audioState, ed.sourceLoading]);
  /**
   * Every saved version gets its MP4 by itself (owner 12.12): «Сохранить версию», an autosave, a revert or an opened version without a
   * file starts the render of THAT version here, in the background, with its progress; a newer save cancels the older render (its
   * choice about the post goes on to the newer one). A failed or stopped render is not restarted in a loop: one «Повторить» button.
   */
  const [renderVersion, setRenderVersion] = useState<number | null>(null);
  // redesign 13.12: the version the editor opened with is never rendered by itself (no hidden export on open); a save here is
  const openedVersion = useRef<number>(ed.savedVersion);
  const [autoRun, setAutoRun] = useState(false);
  const [failed, setFailed] = useState<number | null>(null);
  const [stopped, setStopped] = useState<number | null>(null);
  const superseded = useRef(false);
  const runIntent = useRef<boolean | undefined>(undefined);
  const carryIntent = useRef<boolean | undefined>(undefined);
  /** `toPost`: true = «Заменить в посте», false = only the project, undefined = the server decides (never a ready/approved/scheduled post) */
  async function run(toPost?: boolean, auto = false) {
    if (!ed.file) {
      if (ed.sourceLoading) { setAsk(null); setErr(""); setWaitFile({ toPost }); return; }
      setErr("Подключите видеофайл: экспорт идёт из него."); return;
    }
    setAsk(null); setPostResult(null);
    // the render needs the GPU: a speech model kept loaded for the session is freed first (it waits for a recognition still running)
    void import("@/lib/video-editor/client/asr").then((m) => m.releaseAsrModel()).catch(() => undefined);
    setErr(""); setFailed(null); setStopped(null); setAutoRun(auto); runIntent.current = toPost; setProgress({ progress: 0, phase: "audio" });
    const version = ed.dirty ? await ed.save({ note: "Перед экспортом" }) : ed.savedVersion;
    if (version === null) { setProgress(null); setAutoRun(false); return; }
    setRenderVersion(version);
    abort.current = new AbortController();
    try {
      const music = ed.proj.music && ed.music ? { audio: ed.music, settings: ed.proj.music } : null;
      const layer = ed.mp.anims?.length && ed.claudeLayer ? await ed.claudeLayer() : null;
      if (ed.mp.anims?.length && !layer) ed.say("Анимации не попадут в файл: они ещё не загрузились. Откройте вкладку «Автомонтаж» и повторите экспорт.", "bad");
      setProgress({ progress: 0, phase: "prepare" });
      // the screen stays on and the person knows the tab must stay: the plaque layer is drawn by this page
      let lock: { release: () => Promise<void> } | null = null;
      try { lock = await (navigator as unknown as { wakeLock?: { request: (k: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen") ?? null; } catch { /* not allowed: fine */ }
      const exportStarted = performance.now();
      let wentHidden = false;
      const onVis = () => { if (document.hidden) wentHidden = true; };
      document.addEventListener("visibilitychange", onVis);
      let own: Awaited<ReturnType<typeof exportInserts>> | null = null;
      let r;
      try {
        own = ed.proj.inserts?.length ? await exportInserts(ed.proj.inserts, abort.current.signal) : null;
        r = await exportMontageMp4(ed.file, ed.mp, {
          voice: ed.audio, music, speech: ed.analysis?.spans, onProgress: setProgress, signal: abort.current.signal, overlay: layer?.frame,
          inserts: own?.at, mute: mutedOutputSpans(ed.proj), dips: dipOutputSpans(ed.proj),
        });
      } finally { layer?.done(); own?.done(); document.removeEventListener("visibilitychange", onVis); void lock?.release().catch(() => undefined); }
      if (r.missedOverlayFrames > 0) setErr(t("montage.export.missed", { n: r.missedOverlayFrames, total: r.overlayFrames }));
      else if (wentHidden && r.overlayFrames) ed.say(t("montage.export.hidden"), "info");
      let seconds = r.expectedSeconds;
      try { const f = new File([r.blob], "check.mp4", { type: "video/mp4" }); seconds = (await probeVideoFile(f)).duration; } catch { /* some browsers cannot play the codec they just wrote */ }
      const done = { url: URL.createObjectURL(r.blob), blob: r.blob, version, width: r.width, height: r.height, seconds, expected: r.expectedSeconds, codec: `${r.videoCodec}${r.audioCodec ? ` + ${r.audioCodec}` : ", без звука"}`, warn: [!r.audioCodec ? "В ролике нет звука: проверьте, что в исходном видео есть звук или добавьте музыку." : "", !exportMatchesPreview(seconds, r.expectedSeconds) ? `Длина файла ${seconds.toFixed(1)} с, ожидалось ${r.expectedSeconds.toFixed(1)} с — отличается больше чем на 5%. Проверьте ролик перед публикацией.` : ""].filter(Boolean).join(" ") };
      setExp((old) => { if (old) URL.revokeObjectURL(old.url); return done; });
      ed.reportExport?.({ exportSec: (performance.now() - exportStarted) / 1000, outputSec: seconds, cuts: (ed.proj.cuts ?? []).length, animations: ed.proj.claude?.animations?.length ?? 0, zooms: (ed.proj.zooms ?? []).length, captionCards: (ed.mp as { cards?: unknown[] }).cards?.length ?? 0 });
      // P1-5 (09.12): the finished reel is ALWAYS kept at once — in the project (Library «Видео», any device) and, for a project of a post,
      // in that post too (the post renders and becomes «Готов»). Before, a post's project waited for «Отправить в пост» and a closed tab lost it.
      if (ed.canWrite && !(await upload(done, toPost))) setFailed(version);
    } catch (e) {
      // a newer saved version took over: no error, its render starts next
      if (superseded.current) { if (toPost !== undefined) carryIntent.current = toPost; }
      else { setErr(exportErrorText(e)); if (e instanceof DOMException && e.name === "AbortError") setStopped(version); else setFailed(version); }
    } finally { superseded.current = false; setProgress(null); setRenderVersion(null); setAutoRun(false); abort.current = null; }
  }

  async function upload(given?: ExportFile, toPost?: boolean): Promise<boolean> {
    const exp = given ?? current;
    if (!exp) return false;
    if (exp.blob.size > VIDEO_LIMITS.maxExportBytes) { setErr("Готовое видео больше 200 МБ."); return false; }
    setUploading(true); setErr("");
    try {
      const fd = new FormData();
      fd.set("file", new File([exp.blob], `${ed.project.title || "video"}.mp4`, { type: "video/mp4" })); fd.set("version", String(exp.version));
      if (toPost !== undefined) fd.set("toPost", toPost ? "1" : "0");
      const r = await api<{ assetId: string; stale: boolean; superseded?: boolean; postId: string | null; postUpdated?: boolean; postSkipped?: PostResult["skipped"]; postError?: string }>(`/api/video/projects/${ed.projectId}/export`, { method: "POST", body: fd });
      // a newer version's file is already on the server (another tab or device): it stays, this older one is not shown as saved
      if (r.superseded) { await loadLink(); return true; }
      setServerExport({ version: exp.version, has: true });
      const pr: PostResult = { updated: !!r.postUpdated, ...(r.postSkipped ? { skipped: r.postSkipped } : {}), ...(r.postError ? { error: r.postError } : {}) };
      setPostResult(r.postId ? pr : null);
      ed.say(savedText(r.postId, pr), pr.skipped === "changed" ? "bad" : "ok");
      await loadLink();
      return true;
    } catch (e) { setErr(errorMessage(e)); return false; } finally { setUploading(false); }
  }

  /** The Meta sound goes into the linked Reel post (it is published with it); a change sends the post to the decision again. */
  async function setAudio(v: PickedAudio | null) {
    if (!link?.postId || audioBusy) return;
    setAudioBusy(true); setLinkErr("");
    try {
      await api(`/api/posts/${link.postId}`, { method: "PATCH", body: { metaAudio: v } });
      setLink((l) => (l ? { ...l, metaAudio: v } : l));
      ed.say(v ? "Музыка Instagram выбрана. Пост нужно одобрить заново." : "Музыка Instagram убрана.", "ok");
    } catch (e) { setLinkErr(errorMessage(e)); } finally { setAudioBusy(false); }
  }

  /** Link to a post (or create one). Linking an already linked post puts the saved video into it again: this is «Отправить в пост» for the saved export. */
  async function doLink(body: { postId?: string; create?: boolean }, okText = "Видео привязано к посту Reels.") {
    if (linking) return false;
    setLinking(true); setLinkErr("");
    try { await api(`/api/video/projects/${ed.projectId}/link`, { method: "POST", body }); await loadLink(); ed.say(okText, "ok"); return true; } catch (e) { setLinkErr(errorMessage(e)); return false; } finally { setLinking(false); }
  }

  // an automatic render (auto montage, «Скачать видео с титрами»): the current version's file made here already is the answer
  const [emitTick, setEmitTick] = useState(0);
  runRef.current = () => {
    if (progress || waitFile) return Promise.resolve();
    if (exp && exp.version === ed.savedVersion && !ed.dirty) { setEmitTick((n) => n + 1); return Promise.resolve(); }
    return run();
  };
  runLatest.current = run;
  const savedNow = serverExport.has && !!exp && serverExport.version === exp.version;
  useEffect(() => {
    onStateRef.current?.({ running: !!progress || !!waitFile, progress: progress?.progress ?? 0, url: exp?.url ?? null, seconds: exp?.seconds ?? null, bytes: exp?.blob.size ?? null, error: err, uploading, saved: savedNow, version: exp?.version ?? null, auto: autoRun });
  }, [progress, waitFile, exp, err, uploading, savedNow, autoRun, emitTick]);

  // ---- the automatic render of the saved version (autoExportStep decides; this only follows it)
  const hasEncoder = typeof window === "undefined" || typeof (window as unknown as { VideoEncoder?: unknown }).VideoEncoder !== "undefined";
  const hold = !ed.file || ed.audioState === "working" || ed.asr.busy || ed.musicLoading || (!!ed.mp.anims?.length && ed.layerReady === false) || !!ed.holdExport || !!ask || !!waitFile;
  const step = autoExportStep({
    canWrite: ed.canWrite && hasEncoder, savedVersion: ed.savedVersion, exportedVersion: serverExport.has ? serverExport.version : null,
    dirty: ed.dirty, saving: ed.saving, hold, running: progress ? { version: renderVersion } : null, failed, stopped, openedVersion: openedVersion.current,
  });
  /** the opened version has no file and nothing renders it by itself: the person's «Выгрузить видео» is the way */
  const openGate = ed.savedVersion <= openedVersion.current;
  const stepKey = step.kind === "none" ? "" : `${step.kind}:${step.version}`;
  useEffect(() => {
    if (step.kind === "cancel") { superseded.current = true; abort.current?.abort(); return; }
    if (step.kind !== "start") return;
    // a short pause: a save that is followed at once by another step (a translation, a second save) does not start a render to drop
    const id = setTimeout(() => { const intent = carryIntent.current; carryIntent.current = undefined; void runLatest.current(intent, true); }, 1500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey]);

  const fileVersion = Math.max(exp?.version ?? 0, serverExport.has ? serverExport.version ?? 0 : 0) || null;
  const view = downloadView({ savedVersion: ed.savedVersion, fileVersion, running: progress ? { version: renderVersion, progress: progress.progress } : null });
  const making = progress ? { v: renderVersion ?? ed.savedVersion, pct: Math.round(progress.progress * 100) } : null;
  /** the file of a version at hand: rendered here, else the one stored on the server */
  const fileOf = (v: number | null) => (v === null ? null : exp && exp.version === v ? { url: exp.url, name: `${(ed.project.title || "video").replace(/[^\p{L}\p{N}_-]+/gu, "-")}-v${exp.version}.mp4` }
    : pack?.video && pack.video.version === v ? { url: pack.video.url, name: pack.video.fileName } : null);
  const previous = view.kind === "previous" ? fileOf(view.version) : view.kind === "making" ? fileOf(view.previous) : null;
  const previousVersion = view.kind === "previous" ? view.version : view.kind === "making" ? view.previous : null;
  const target = view.kind !== "current";
  // why the current version has no file yet, in words (no instruction to press anything)
  const waitText = !target || progress || uploading || err || ask || waitFile ? ""
    : !ed.canWrite ? "" : !hasEncoder ? t("montage.autoExport.unsupported")
    : ed.dirty ? t("montage.autoExport.afterSave")
    : !ed.file && !ed.sourceLoading ? t("montage.autoExport.needFile", { v: ed.savedVersion })
    : openGate ? ""
    : t("montage.autoExport.soon", { v: ed.savedVersion });
  return (
    <div className="space-y-4" data-testid="publish-panel">
      <section className="card p-3" data-testid="export-card">
        <div className="flex flex-wrap items-center gap-2"><h3 className="h2 flex-1">Экспорт MP4</h3>
          {view.kind === "current" && <span className="chip bg-ok/10 text-ok-text" data-testid="export-state">{t("montage.autoExport.current", { v: view.version })}</span>}</div>

        {/* the current version's file is being made: its progress, never an old file in its place */}
        {(progress || uploading) && (
          <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="export-making" data-auto={autoRun ? "1" : undefined}>
            <div className="min-w-[160px] flex-1" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={making?.pct ?? 100} aria-label={t("montage.autoExport.progressAria")}>
              <div className="text-sm font-semibold" role="status">{uploading && !progress ? t("montage.autoExport.uploading", { v: exp?.version ?? ed.savedVersion })
                : !making || progress?.phase === "audio" || progress?.phase === "prepare" || renderVersion === null ? t("montage.autoExport.preparing", { v: making?.v ?? ed.savedVersion })
                : progress?.phase === "finish" ? t("montage.autoExport.uploading", { v: making.v })
                : `${t("montage.autoExport.making", { v: making.v, pct: making.pct })}${progress?.etaSec ? ` · ${t("montage.export.eta", { s: progress.etaSec })}` : ""}`}</div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-stone-2"><div className="h-full bg-primary transition-[width]" style={{ width: `${uploading && !progress ? 100 : making?.pct ?? 0}%` }} /></div>
            </div>
            {progress && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => abort.current?.abort()} data-testid="export-cancel">{t("montage.autoExport.stop")}</button>}
          </div>
        )}
        {progress && <p className="mt-1 text-xs text-muted">{t("montage.export.keepOpen")}</p>}
        {waitFile && <div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-sm text-muted" role="status" data-testid="export-wait-source">{ed.sourceLoading}</span>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setWaitFile(null)} data-testid="export-wait-cancel">{t("montage.ed.sourceWaitCancel")}</button></div>}
        {waitText && <div className="mt-2 flex flex-wrap items-center gap-2"><p className="text-sm text-muted" role="status" data-testid="export-wait">{waitText}</p>
          {!hasEncoder && <button type="button" className="btn-ghost min-h-[40px]" onClick={() => void request()} data-testid="export-retry">{t("montage.export.retry")}</button>}</div>}
        {ask && (
          // H2/M1: asked BEFORE the render; the safe choice is first and focused (nothing leaves the project unless the person says so)
          <div className="mt-2 space-y-2 rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm" role="alertdialog" aria-label={t("montage.editor.wp2.export.askTitle")} data-testid="export-ask" data-kind={ask.kind}>
            <p className="font-semibold">{ask.kind === "locked" ? (ask.status === "scheduled" ? t("montage.editor.wp2.export.askScheduled") : t("montage.editor.wp2.export.askPublished")) : ask.status === "approved" ? t("montage.editor.wp2.export.askApproved") : t("montage.editor.wp2.export.askReady")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-[44px]" autoFocus onClick={() => void run(false)} data-testid="export-project-only">{t("montage.editor.wp2.export.projectOnly")}</button>
              {ask.kind === "replace" && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => void run(true)} data-testid="export-replace-post">{t("montage.editor.wp2.export.replaceInPost")}</button>}
              {ask.kind === "locked" && ask.status === "scheduled" && ed.canWrite && <button type="button" className="btn-ghost min-h-[44px]" disabled={unscheduling} onClick={() => void unscheduleAndRun(ask.postId)} data-testid="export-unschedule">{t("montage.editor.wp2.export.unschedule")}</button>}
              <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setAsk(null)}>{t("montage.editor.wp2.redoNo")}</button>
            </div>
          </div>
        )}
        {err && <div className="mt-2 flex flex-wrap items-center gap-2"><p role="alert" className="text-sm text-bad-text" data-testid="publish-error">
          {failed !== null && failed === ed.savedVersion && exp?.version !== failed ? `${t("montage.autoExport.failed", { v: failed })} ` : stopped !== null && stopped === ed.savedVersion ? `${t("montage.autoExport.stopped", { v: stopped })} ` : ""}{err}</p>
          {!progress && !waitFile && (ed.file || ed.sourceLoading) && <button type="button" className="btn-ghost min-h-[40px]" onClick={() => void request()} data-testid="export-retry">{t("montage.export.retry")}</button>}</div>}

        {/* the current version's file: rendered here (player, details, where it was saved) or the one stored on the server */}
        {view.kind === "current" && exp && exp.version === view.version && (
          <div className="mt-3 space-y-2 rounded-lg border border-line p-3" data-testid="export-result">
            <div className="text-sm"><b>Готово:</b> {exp.width}×{exp.height}, {exp.seconds.toFixed(1)} с, {(exp.blob.size / 1048576).toFixed(1)} МБ, версия v{exp.version} <span className="text-xs text-muted">({exp.codec})</span></div>
            {exp.warn && <p className="text-sm text-warn-text" role="status">{exp.warn}</p>}
            <video src={exp.url} controls playsInline className="max-h-[320px] rounded-lg bg-ink" aria-label="Готовое видео" />
            <div className="flex flex-wrap gap-2">
              <a className="btn-ghost min-h-[44px]" href={exp.url} download={fileOf(exp.version)?.name} data-testid="download" data-version={exp.version}>{t("montage.autoExport.download")}</a>
              {/* saved by itself after the build; the button stays only to repeat a save that failed */}
              {ed.canWrite && !savedNow && <button type="button" className="btn-primary min-h-[44px]" disabled={uploading} onClick={() => void upload()} data-testid="upload-btn">{uploading ? t("montage.editor.wp2.export.saving") : t("montage.editor.wp2.export.saveAgain")}</button>}
            </div>
            <p className="text-sm" role="status" data-testid="export-saved-where">{uploading ? t("montage.editor.wp2.export.saving") : savedNow ? savedText(ed.project.postId || link?.postId || null, postResult) : ed.canWrite ? t("montage.editor.wp2.export.notSaved") : ""}</p>
            {/* kept only in the project although the post is open for it: the explicit way to put it there now */}
            {savedNow && ed.canWrite && link?.postId && postResult && !postResult.updated && postResult.skipped !== "locked" && !LOCKED.has(link.postStatus ?? "") && (
              <button type="button" className="btn-ghost min-h-[44px]" disabled={linking} onClick={() => void doLink({ postId: link.postId! }, t("montage.editor.wp2.export.savedPost")).then((ok) => { if (ok) setPostResult({ updated: true }); })} data-testid="export-to-post-now">{t("montage.editor.wp2.export.replaceInPost")}</button>
            )}
          </div>
        )}
        {view.kind === "current" && !(exp && exp.version === view.version) && pack?.video?.current && (
          <div className="mt-3 space-y-2 rounded-lg border border-line p-3" data-testid="saved-export">
            <div className="text-sm"><b>Сохранённый ролик</b> · версия v{view.version}{pack.video.seconds ? ` · ${Math.round(pack.video.seconds)} с` : ""}</div>
            <video src={pack.video.url} controls playsInline preload="metadata" className="max-h-[320px] rounded-lg bg-ink" aria-label="Сохранённый ролик" />
            <div className="flex flex-wrap gap-2">
              <a className="btn-ghost min-h-[44px]" href={pack.video.url} download={pack.video.fileName} data-testid="download" data-version={view.version}>{t("montage.autoExport.download")}</a>
              {ed.canWrite && link?.postId && <button type="button" className="btn-primary min-h-[44px]" disabled={linking} onClick={() => void doLink({ postId: link.postId! }, t("content.videoPublish.videoVPoste"))} data-testid="send-saved">{linking ? "Отправляю…" : "Отправить в пост"}</button>}
            </div>
          </div>
        )}
        {/* an older file is never offered as the current one: a quiet link, named for what it is */}
        {previous && previousVersion !== null && (
          <p className="mt-2 text-sm text-muted" data-testid="download-previous">
            <a className="underline" href={previous.url} download={previous.name} data-version={previousVersion}>{t("montage.autoExport.previous", { v: previousVersion })}</a>
          </p>
        )}
        {/* the person's own render (the same version again, or a version the automatic one cannot reach here) */}
        {!progress && !uploading && !ask && !waitFile && !err && !waitText && (ed.file || ed.sourceLoading) && (
          <button type="button" className={clsx("mt-2 min-h-[44px]", view.kind === "current" || ed.canWrite ? "btn-ghost" : "btn-primary")} onClick={() => void request()} data-testid="export-btn">
            {view.kind === "current" ? t("montage.autoExport.rebuild") : t("montage.autoExport.build")}</button>
        )}
        {openGate && view.kind !== "current" && !progress && !uploading && !ask && !waitFile && !err && !waitText && (ed.file || ed.sourceLoading) && (
          <p className="mt-1 text-xs text-muted" data-testid="export-open-hint">{t("montage.autoExport.openHint")}</p>
        )}
      </section>

      <section className="card p-3" data-testid="post-link">
        <h3 className="h2">Пост Reels</h3>
        {link?.postId ? <>
          <p className="mt-1 text-sm">{t("montage.editor.wp2.export.linkedHint")}</p>
          <p className="text-sm text-muted">Публикация — в «Решениях».</p>
          <Link className="btn-primary mt-2 inline-flex min-h-[44px] items-center" href={`/content/posts/${link.postId}`} data-testid="open-post">{t("content.videoPublish.otkrytPostReels")}</Link>
        </>
          : <p className="mt-1 text-sm text-muted">{t("content.videoPublish.videoPokaBezPosta")}</p>}
        {linkErr && <p role="alert" className="mt-2 text-sm text-bad-text" data-testid="link-error">{linkErr}</p>}
        {ed.canWrite && !link?.postId && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            {link && link.posts.length > 0 && (
              <label className="block min-w-[200px] flex-1"><span className="label !mb-0.5">Черновик Reels</span>
                <select className="input" value={postPick} onChange={(e) => setPostPick(e.target.value)} data-testid="post-select">
                  <option value="">Выберите пост</option>
                  {link.posts.map((p) => <option key={p.id} value={p.id}>{(p.caption || p.brief || "Без названия").slice(0, 60)} · {STATUS_TEXT[p.status as keyof typeof STATUS_TEXT] ?? p.status}</option>)}
                </select></label>
            )}
            <button type="button" className="btn-ghost min-h-[44px]" disabled={!postPick || linking} onClick={() => void doLink({ postId: postPick })}>Привязать</button>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={linking} onClick={() => void doLink({ create: true })} data-testid="create-post">{linking ? "Создаю…" : t("content.videoPublish.sozdatPostReels")}</button>
          </div>
        )}
      </section>

      {link?.postId ? (
        <MetaAudioPicker business={ed.project.business} value={link.metaAudio ?? null} onChange={setAudio} busy={audioBusy} disabled={!ed.canWrite || ["publishing", "published"].includes(link.postStatus ?? "")} />
      ) : (
        <section className="card p-3" data-testid="meta-audio-nopost">
          <h3 className="h2">Музыка Instagram</h3>
          <p className="mt-1 text-sm text-muted">Трек Instagram выбирают для поста Reels: сначала привяжите ролик к посту.</p>
        </section>
      )}

      <section className="card p-3" data-testid="manual-pack">
        <h3 className="h2">Если выкладываете сами</h3>
        <p className="text-xs text-muted">Видео, подпись и шаги, чтобы выложить Reels вручную.</p>
        {!pack ? <p className="mt-2 text-sm text-muted">Пакет появится после первого экспорта.</p> : (
          <>
            {packRemarks(pack.warnings).length > 0 && <ul className="mt-2 space-y-1 text-sm text-warn-text" role="status" data-testid="pack-remarks">{packRemarks(pack.warnings).map((w) => <li key={w.code}>• {w.text}</li>)}</ul>}
            {pack.notes?.length > 0 && <ul className="mt-2 space-y-1 text-xs text-muted" data-testid="pack-notes">{pack.notes.map((n) => <li key={n.code}>{n.text}</li>)}</ul>}
            {/* no post: the one-click way to make it (the same link code as «Пост Reels» above), not an instruction */}
            {!link?.postId && pack.warnings.some((w) => w.code === "no_post") && (
              <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="pack-no-post">
                <span className="text-sm text-muted">{t("montage.autoExport.noPost")}</span>
                {ed.canWrite && <button type="button" className="btn-ghost min-h-[44px]" disabled={linking} onClick={() => void doLink({ create: true })} data-testid="pack-create-post">{linking ? "Создаю…" : t("content.videoPublish.sozdatPostReels")}</button>}
              </div>
            )}
            {/* the file is the current version's, or the progress of making it */}
            {view.kind === "current" && fileOf(view.version) && <p className="mt-2 text-sm"><a className="text-primary underline" href={fileOf(view.version)!.url} download={fileOf(view.version)!.name} data-testid="pack-download" data-version={view.version}>{fileOf(view.version)!.name}</a>
              {pack.video?.current ? ` · ${(pack.video.bytes / 1048576).toFixed(1)} МБ${pack.video.seconds ? ` · ${Math.round(pack.video.seconds)} с` : ""}` : ""}</p>}
            {pack.copyText && (
              <div className="mt-2"><pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-stone p-2 text-sm">{pack.copyText}</pre>
                <button type="button" className="btn-ghost mt-1 min-h-[44px]" onClick={() => void navigator.clipboard.writeText(pack.copyText).then(() => ed.say("Подпись и хэштеги скопированы.", "ok"), () => ed.say("Не удалось скопировать: выделите текст вручную.", "bad"))}>Скопировать подпись</button></div>
            )}
            <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-sm">{pack.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            {making ? <p className="mt-2 text-sm font-semibold text-muted" role="status" data-testid="pack-state">{t("montage.autoExport.packMaking", { v: making.v, pct: making.pct })}</p>
              : view.kind === "current" && pack.ready ? <p className="mt-2 text-sm font-semibold text-ok-text" data-testid="pack-state">{t("montage.autoExport.packReady")}</p> : null}
          </>
        )}
      </section>
    </div>
  );
}
