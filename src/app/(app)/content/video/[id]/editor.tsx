"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { Icon } from "@/components/ui";
import { drawMontage } from "@/lib/montage/compose";
import { DEFAULT_FRAME, drawFootage, frameSize } from "@/lib/montage/frame";
import { footageZoom } from "@/lib/montage/zoom";
import { buildTimeMap, outputToSource, sourceToOutput } from "@/lib/montage/time-map";
import type { MontageProject, Rect } from "@/lib/montage/types";
import { commit, commitSince, redo as histRedo, setLive, undo as histUndo, canRedo, canUndo, historyOf, type History } from "@/lib/video-editor/history";
import { bandFractions, clampMove, keepFonts, moveAnim } from "@/lib/video-editor/plaques";
import { toProject, type MontageDoc } from "@/lib/video-editor/doc";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { decodeAudio, analyzeAudio, probeVideoFile, type AudioAnalysis, type DecodedAudio } from "@/lib/video-editor/client/media";
import { deleteFile, getFile, musicKey, putFile, sourceKey } from "@/lib/video-editor/client/idb";
import { fetchLibraryTrack } from "@/lib/video-editor/client/music";
import { asrErrorMessage, transcribeWords, type AsrProgress } from "@/lib/video-editor/client/asr";
import { cloudCaptionWords, refineCaptionWords, startEarlyTranscript, type CloudAsrConfig } from "@/lib/montage/cloud-asr";
import { CLOUD_ASR_CHUNK_MAX_SEC, CLOUD_ASR_MAX_VIDEO_SEC } from "@/lib/montage/cloud-asr-shared";
import { loadGlossary } from "@/lib/montage/glossary";
import type { Word } from "@/lib/montage/types";
import { withWords } from "@/lib/video-editor/engine";
import { retimeWords } from "@/lib/video-editor/retime";
import { isMontageGenre } from "@/lib/montage/genre-guide";
import { markAutoMontageStarted, pendingAutoMontage } from "@/lib/video-editor/auto-montage";
import { detectLanguage } from "@/lib/video-editor/caption-text";
import type { EditorProps } from "./editor-types";
import type { Ed } from "./ed";
import { TranscriptPanel } from "./panel-transcript";
import { CaptionsPanel } from "./panel-captions";
import { EdlPanel } from "./panel-edl";
import { PlaquesPanel } from "./panel-plaques";
import { AudioPanel } from "./panel-audio";
import { VersionsPanel } from "./panel-versions";
import { PublishPanel } from "./panel-publish";
import { Timeline } from "./timeline";
import { clock } from "./util";
import { loadBundledFace } from "@/lib/video-editor/client/fonts";
import { styleFamilies } from "@/lib/video-editor/brand-style";
import { projectFromClaude, type ClaudeMontagePlan } from "@/lib/montage/claude/plan";
import { useClaudeMontage, type TextHit } from "./claude-montage";
import { BrandSuggestCard } from "./panel-brand-suggest";
import { TimelineTools } from "./timeline-tools";
import { dipOutputSpans, mutedOutputSpans, removeItem, type TlRef } from "@/lib/video-editor/timeline";
import { previewFrame, previewMedia, type PreviewMedia } from "@/lib/video-editor/client/inserts";
import { fitInsertsToCuts, insertAlpha } from "@/lib/video-editor/broll";
import { insertAt } from "@/lib/video-editor/timeline";
import { useMusicPreview } from "@/lib/video-editor/client/music-preview";
import { t as tl } from "@/i18n";

/** The canvas draws with the brand fonts: load the bundled families of the style (the paint loop redraws once they arrive). */
function useStyleFonts(fontFamily: string) {
  useEffect(() => {
    for (const fam of styleFamilies({ fontFamily })) { void loadBundledFace(fam, 400); void loadBundledFace(fam, 700); }
  }, [fontFamily]);
}

const TABS = [
  { id: "text", label: "Текст и вырезы" }, { id: "ai", label: "Автомонтаж" }, { id: "captions", label: "Титры и кадр" }, { id: "plaques", label: "Вставки" },
  { id: "audio", label: "Музыка" }, { id: "versions", label: "Версии" }, { id: "publish", label: "Экспорт и пост" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * The source file from the panel, in 8 MB range requests with a retry each: one long download of a big video was cut off by the
 * network now and then ("Failed to fetch"), and the player stayed empty.
 */
async function fetchInParts(url: string): Promise<Blob | null> {
  const part = 8 * 1024 * 1024;
  const parts: Blob[] = [];
  let type = "video/mp4", size = Infinity;
  for (let start = 0; start < size; start += part) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        const r = await fetch(url, { headers: { range: `bytes=${start}-${start + part - 1}` } });
        if (r.status === 200) return await r.blob(); // the server ignored the range: the whole file came
        if (r.status !== 206) return null;
        const total = Number(/\/(\d+)$/u.exec(r.headers.get("content-range") ?? "")?.[1]);
        if (Number.isFinite(total)) size = total;
        type = r.headers.get("content-type") ?? type;
        parts.push(await r.blob());
        ok = true;
      } catch { /* retry this part */ }
    }
    if (!ok) return null;
    if (size === Infinity) break;
  }
  return new Blob(parts, { type });
}

export function Editor({ project, doc, canWrite, ai, brand, brandStyle, sourceUrl, referenceEnabled, cloudAsr }: EditorProps) {
  const [hist, setHist] = useState<History<MontageDoc>>(() => historyOf(doc));
  const [saved, setSaved] = useState<{ doc: MontageDoc; version: number }>({ doc, version: project.currentVersion });
  // ?revise=… from the post page: open «Автомонтаж» with the request in the edit box (only the parts it names will change)
  // The automatic montage the owner already asked for: stored in the project by «Ролик из материалов» (`doc.autoMontage`), so it runs
  // on any link that opens the project the first time (07.12: opened from the list or «Открыть в редакторе», the owner had to press
  // «Смонтировать» and guess a genre). `?auto=claude` (older links) still works. Started once per project on this browser.
  const [pending] = useState(() => pendingAutoMontage(doc, project.id, canWrite));
  const [autoClaude] = useState(() => Boolean(pending) || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("auto") === "claude"));
  const [autoReq] = useState(() => (pending?.request ?? (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("req") ?? "")).slice(0, 1500));
  // SA MG7: the genre picked on a Reels idea (`?genre=`) or by the director of «Ролик из материалов» is preselected
  const [initialGenre] = useState(() => { const g = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("genre"); return isMontageGenre(g) ? g : pending?.genre; });
  const [reviseText] = useState(() => (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("revise") ?? "").slice(0, 2000));
  const [autoFrames] = useState(() => Boolean(pending?.frames) || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("frames") === "1"));
  const [tab, setTab] = useState<Tab>(reviseText || autoClaude ? "ai" : "text");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad" | "info"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(project.title);

  // ---- source file (stays in the browser)
  const [file, setFile] = useState<File | null>(null);
  const [fileState, setFileState] = useState<"loading" | "missing" | "ready" | "mismatch">("loading");
  const [url, setUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ width: number; height: number } | null>(null);
  const [audio, setAudio] = useState<DecodedAudio | null>(null);
  const [analysis, setAnalysis] = useState<AudioAnalysis | null>(null);
  const [audioState, setAudioState] = useState<"idle" | "working" | "none">("idle");

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const projRef = useRef<MontageProject>(toProject(hist.present));
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const stopAt = useRef<number | null>(null);

  const histRef = useRef(hist);
  histRef.current = hist;
  const proj = hist.present;
  useStyleFonts(proj.style.fontFamily);
  const mp = useMemo(() => toProject(proj), [proj]);
  projRef.current = mp;
  const map = useMemo(() => (mp.cuts?.length ? buildTimeMap(mp.duration, mp.cuts) : null), [mp.cuts, mp.duration]);
  const outDur = map?.outputDuration ?? mp.duration;
  const dirty = hist.present !== saved.doc;

  const say = useCallback((text: string, tone: "ok" | "bad" | "info" = "info") => setMsg({ tone, text }), []);

  const setProj = useCallback((fn: (p: MontageDoc) => MontageDoc) => {
    if (!canWrite) { say("У вас только просмотр: правки недоступны.", "bad"); return; }
    setHist((h) => {
      const next = fn(h.present);
      // the cuts changed (words cut in «Текст и вырезы», a range on the timeline, the plan): b-roll never runs across a cut
      return commit(h, next.cuts !== h.present.cuts && next.inserts?.length ? { ...next, inserts: fitInsertsToCuts(next.inserts, next.cuts) } : next);
    });
  }, [canWrite, say]);

  // ---- load the file from IndexedDB
  const uploadedSrc = useRef(false);
  const attach = useCallback(async (f: File, remember: boolean) => {
    try {
      const m = await probeVideoFile(f);
      if (Math.abs(m.duration - doc.duration) > Math.max(0.5, doc.duration * 0.02)) { setFileState("mismatch"); say(`Длительность файла ${m.duration.toFixed(1)} с, а в проекте ${doc.duration.toFixed(1)} с. Это другой ролик.`, "bad"); return; }
      if (f.size > VIDEO_LIMITS.maxBytes) { say("Файл больше 100 МБ.", "bad"); return; }
      if (remember) await putFile(sourceKey(project.id), f);
      setFile(f); setMeta({ width: m.width, height: m.height }); setFileState("ready");
      // a file picked on this device and not on the server yet: it goes to the business's materials, so the project opens on any device
      // (also a file kept only in this browser's storage: the device that edited the project uploads it once)
      if (!sourceUrl && canWrite && !uploadedSrc.current) {
        uploadedSrc.current = true;
        void import("@/components/marketing/pool-uploader").then(({ uploadFile }) => uploadFile(f, project.business, () => undefined))
          .then((u) => {
            // the montage remembers its source: the page finds it on any device even when the size check would not
            if (u.assetId) setHist((h) => commit(h, { ...h.present, sourceAssetId: u.assetId! }));
            say("Исходник сохранён в материалах: проект откроется на любом устройстве.", "ok");
          })
          .catch(() => say("Исходник не удалось сохранить на сервере: на других устройствах файл придётся выбрать заново.", "bad"));
      }
    } catch (e) { setFileState("missing"); say(errorMessage(e), "bad"); }
  }, [doc.duration, project.id, project.business, sourceUrl, canWrite, say]);
  useEffect(() => {
    let live = true;
    void getFile(sourceKey(project.id)).then(async (f) => {
      if (!live) return;
      if (f) { void attach(f, false); return; }
      // Ролик собран ИИ из видео в боте (`?source=`): исходник лежит в материалах панели, берём его оттуда и запоминаем в браузере
      if (sourceUrl) {
        try {
          const blob = await fetchInParts(sourceUrl);
          if (blob && live) { void attach(new File([blob], "source.mp4", { type: blob.type || "video/mp4" }), true); return; }
        } catch { /* нет доступа или сети: остаётся ручной выбор файла */ }
      }
      if (live) setFileState("missing");
    });
    return () => { live = false; };
  }, [project.id, attach, sourceUrl]);

  useEffect(() => {
    if (!file) return;
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => { URL.revokeObjectURL(u); setUrl(null); };
  }, [file]);

  // ---- audio: decode + analyse in the background (the player does not wait for it)
  useEffect(() => {
    if (!file) return;
    let live = true;
    setAudioState("working");
    void (async () => {
      const a = await decodeAudio(file);
      if (!live) return;
      if (!a) { setAudio(null); setAnalysis(null); setAudioState("none"); return; }
      setAudio(a);
      setAnalysis(analyzeAudio(a));
      setAudioState("idle");
    })();
    return () => { live = false; };
  }, [file]);

  // ---- speech (SA recognize + CAP1): Whisper in the browser gives the word times; with MONTAGE_CLOUD_ASR (on as on SA prod) the server hears
  // the same audio in pieces and writes the words right (Gemini, brand spellings, numbers re-checked); alignScript puts them on Whisper's
  // times. Polar: only with the consent tick or the owner's switch. Any failure of the server keeps Whisper's words, and the editor says so.
  const [asr, setAsr] = useState<{ busy: boolean; progress: AsrProgress | null; error: string }>({ busy: false, progress: null, error: "" });
  const asrRun = useRef<AbortController | null>(null);
  // Polar: the owner's server switch only (an old stored consent tick from before 06.12 does not open the cloud)
  const cloudOn = Boolean(cloudAsr?.enabled) && (project.business !== "polar" || cloudAsr?.polarAllowed === true);
  const recognise = useCallback(async (lang: "lv" | "ru" | "en") => {
    if (!file || asrRun.current) return false;
    const ctl = new AbortController();
    asrRun.current = ctl;
    setAsr({ busy: true, progress: null, error: "" });
    const config: CloudAsrConfig = { projectId: project.id, consent: false };
    const terms = Object.values(loadGlossary(project.business).terms ?? {}).map(String);
    const dur = doc.duration;
    try {
      let wave: Float32Array | null = null;
      let early: Promise<string | null> | null = null;
      let words: Word[] = [];
      try {
        // SA speed: with the cloud text the on-device model only gives timings — the fast «base» model for one-piece recordings
        const timingsOnly = cloudOn && dur > 0 && dur <= CLOUD_ASR_CHUNK_MAX_SEC;
        words = await transcribeWords(file, lang, timingsOnly ? "base" : lang === "lv" ? "large-v3-turbo" : "small", (p) => setAsr((a) => ({ ...a, progress: p })), ctl.signal, (w) => {
          wave = w;
          if (cloudOn && dur <= CLOUD_ASR_MAX_VIDEO_SEC) early = startEarlyTranscript(w, { config, brandId: "", language: lang, terms, signal: ctl.signal });
        });
      } catch (e) {
        if (ctl.signal.aborted || !cloudOn || dur > CLOUD_ASR_MAX_VIDEO_SEC) throw e;
        // SA CAP-IOS: no WebGPU or the on-device model failed — the text comes from the server, timings estimated from loudness
        const w = wave ?? await (await import("@remotion/whisper-webgpu")).resampleTo16Khz({ file });
        words = await cloudCaptionWords(w, { config, brandId: "", language: lang, terms, signal: ctl.signal });
      }
      const waveNow = wave as Float32Array | null;
      if (cloudOn && waveNow && words.length && dur <= CLOUD_ASR_MAX_VIDEO_SEC) {
        const refined = await refineCaptionWords(words, waveNow, { config, brandId: "", language: lang, terms, signal: ctl.signal, early }).catch(() => null);
        if (refined) words = refined.words;
        else say("Точный текст титров сейчас недоступен: титры по распознаванию в браузере, проверьте слова.", "info");
      }
      if (!words.length) { setAsr({ busy: false, progress: null, error: "В звуке не найдено речи." }); return false; }
      // the text the project already has (server-corrected, hand-edited) keeps; only its times come from this recognition (SA alignScript)
      setProj((p) => withWords(toProject(p), retimeWords(words, p.words, lang).words, lang) as MontageDoc);
      setAsr({ busy: false, progress: null, error: "" });
      return true;
    } catch (e) {
      setAsr({ busy: false, progress: null, error: asrErrorMessage(e) });
      return false;
    } finally { asrRun.current = null; }
  }, [file, setProj, cloudOn, project.id, project.business, doc.duration, say]);
  // The words of a fresh cut come from the server (whisper.cpp, text corrected and fitted to the sound). In a browser with WebGPU the
  // automatic montage first re-times them on the device, as Social Assist does (whisper-webgpu word times + alignScript keeps the text):
  // captions then follow the speech to the frame. Without WebGPU, with translated captions or on any failure the server's words stay.
  // Off for the automatic run (06.12): Whisper in the page froze the tab for minutes; the server words are DTW-timed and fitted
  // to the sound already. The person can still re-time by hand («Распознать»).
  const [retime, setRetime] = useState<"" | "running" | "done">("done");
  useEffect(() => {
    if (retime) return;
    if (audioState === "none") { setRetime("done"); return; }
    if (!audio || audioState !== "idle") return;
    const words = proj.words ?? [];
    const lang = proj.speechLanguage;
    const gpu = typeof navigator !== "undefined" && "gpu" in navigator;
    if (!words.length || !lang || !gpu || !canWrite || detectLanguage(words.map((w) => w.raw ?? w.text)) !== lang) { setRetime("done"); return; }
    setRetime("running");
    void recognise(lang).finally(() => setRetime("done"));
  }, [retime, audio, audioState, proj.words, proj.speechLanguage, canWrite, recognise]);
  const waitWords = autoClaude && retime !== "done";

  // ---- music track (local too)
  // A library track (`music.trackId`) is fetched from the private route on any device; without it the track is the local file of this browser.
  const [music, setMusic] = useState<DecodedAudio | null>(null);
  const [musicState, setMusicState] = useState<{ loading: boolean; error: string }>({ loading: false, error: "" });
  const trackId = proj.music?.trackId;
  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    if (trackId) {
      setMusicState({ loading: true, error: "" });
      void fetchLibraryTrack(trackId, ctl.signal).then((r) => {
        if (!live) return;
        if ("audio" in r) { setMusic(r.audio); setMusicState({ loading: false, error: "" }); } else { setMusic(null); setMusicState({ loading: false, error: r.error }); }
      });
    } else {
      setMusicState({ loading: false, error: "" });
      void getFile(musicKey(project.id)).then(async (f) => { if (live) setMusic(f ? await decodeAudio(f) : null); });
    }
    return () => { live = false; ctl.abort(); };
  }, [project.id, trackId]);

  // ---- preview: the same painter as the export (footage + captions + plaques)
  const format = proj.frame ?? DEFAULT_FRAME;
  const size = useMemo(() => {
    const s = frameSize(format.format, meta?.width ?? 1080, meta?.height ?? 1920);
    const k = 720 / Math.max(s.w, s.h);
    return { w: Math.round((s.w * k) / 2) * 2, h: Math.round((s.h * k) / 2) * 2 };
  }, [format.format, meta]);

  // own material over the montage: elements for the preview (photos, videos following the playhead)
  const insertCache = useRef(new Map<string, PreviewMedia>());
  const insertsRef = useRef(proj.inserts);
  insertsRef.current = proj.inserts;
  const [, bumpInserts] = useState(0);
  useEffect(() => { previewMedia(insertCache.current, proj.inserts, () => bumpInserts((n) => n + 1)); }, [proj.inserts]);
  useEffect(() => () => { previewMedia(insertCache.current, [], () => undefined); }, []);

  const paint = useCallback(() => {
    const c = canvasRef.current, v = videoRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const p = projRef.current;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#0b0d10"; ctx.fillRect(0, 0, c.width, c.height);
    const time = v?.currentTime ?? 0;
    const own = previewFrame(insertCache.current, insertsRef.current, time, !!v && !v.paused);
    const ownAt = insertAt(insertsRef.current, time);
    const alpha = own && ownAt ? insertAlpha(ownAt, time) : 0;
    // the footage under a fading b-roll, then the b-roll (cross-fade); a b-roll at full opacity hides the footage
    if ((!own || alpha < 1) && v && v.readyState >= 2 && meta) { const z = footageZoom(time, p.zooms, meta.width, meta.height); drawFootage(ctx, (r) => ctx.drawImage(v, r.dx, r.dy, r.dw, r.dh), meta.width, meta.height, c.width, c.height, p.frame ?? DEFAULT_FRAME, z.zoom, z.focus); }
    if (own) { ctx.globalAlpha = alpha; drawFootage(ctx, (r) => ctx.drawImage(own.el, r.dx, r.dy, r.dw, r.dh), own.w, own.h, c.width, c.height, { ...(p.frame ?? DEFAULT_FRAME), fit: "cover", pan: 0.5 }, 1); ctx.globalAlpha = 1; }
    drawMontage(ctx, c.width, c.height, time, p);
  }, [meta]);

  useEffect(() => {
    let raf = 0, last = 0;
    const tick = (now: number) => {
      const v = videoRef.current;
      if (v) {
        const cuts = projRef.current.cuts ?? [];
        if (!v.paused) {
          const hit = cuts.find((c) => v.currentTime >= c.start && v.currentTime < c.end);
          if (hit) { if (hit.end >= projRef.current.duration - 0.02) { v.pause(); v.currentTime = Math.max(0, hit.start - 0.02); } else v.currentTime = hit.end; }
          if (stopAt.current !== null && v.currentTime >= stopAt.current) { v.pause(); stopAt.current = null; }
        }
        if (now - last > 80) { last = now; setT(v.currentTime); }
      }
      paint();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [paint]);

  const seekSource = useCallback((s: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(projRef.current.duration, s));
    setT(v.currentTime);
  }, []);
  const seekOutput = useCallback((o: number) => {
    const m = projRef.current.cuts?.length ? buildTimeMap(projRef.current.duration, projRef.current.cuts) : null;
    const s = m ? outputToSource(m, Math.max(0, Math.min(m.outputDuration, o))) : o;
    if (s !== null) seekSource(s);
  }, [seekSource]);
  const playRange = useCallback((from: number, to: number) => {
    const v = videoRef.current;
    if (!v) return;
    stopAt.current = to; v.currentTime = Math.max(0, from);
    void v.play().catch(() => undefined);
  }, []);
  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    stopAt.current = null;
    if (v.paused) { if (v.currentTime >= projRef.current.duration - 0.05) v.currentTime = 0; void v.play().catch(() => say("Браузер не дал запустить воспроизведение.", "bad")); } else v.pause();
  }, [say]);

  // ---- Claude montage: its cuts, captions and animations go into the document (undo, versions); the code is in `claude`
  const outSize = useMemo(() => { const f = frameSize(format.format, meta?.width ?? 1080, meta?.height ?? 1920); return { width: f.w, height: f.h }; }, [format.format, meta]);
  const claudeVideo = useMemo(() => (meta ? { ...outSize, fps: 30, duration: mp.duration } : null), [meta, outSize, mp.duration]);
  const captionBand = useMemo(() => {
    const look = mp.style.looks[mp.style.defaultLook];
    if (!look) return undefined;
    const h = outSize.width * look.sizePct / 100 * look.lineHeight * Math.min(2, look.maxLines);
    return { top: Math.max(0, Math.round(look.y * outSize.height - h / 2)), height: Math.max(10, Math.round(h)) };
  }, [mp.style, outSize]);
  const applyClaude = useCallback((plan: ClaudeMontagePlan | null) => {
    setProj((d) => {
      if (!plan) {
        const { claude: _c, anims: _a, ...rest } = d;
        void _c; void _a;
        return { ...rest, style: { ...d.style, noPunctuation: undefined }, captionOff: [] };
      }
      const p = projectFromClaude(toProject(d), plan);
      // a revision rebuilds the plaques: the font the owner picked for one stays with it (a move is already in the plan's own position)
      return { ...d, cuts: p.cuts, words: p.words, style: p.style, overlays: p.overlays, zooms: p.zooms, anims: keepFonts(d.anims, p.anims), captionOff: p.captionOff, claude: plan };
    });
  }, [setProj]);
  const claude = useClaudeMontage({
    projectId: project.id, canWrite, url, words: mp.words, video: claudeVideo, sourceTime: t, fontFamily: mp.style.fontFamily,
    timing: mp.anims, captionBand, storedPlan: proj.claude, onApply: applyClaude, onSeek: seekSource, say, initialFeedback: reviseText || undefined, autoRun: autoClaude, initialRequest: autoReq || undefined, initialGenre, referenceEnabled,
    // owner 06.12: no consent ticks in montage. Polar speech stays on this computer (browser Whisper); the cloud text for Polar
    // is switched on for the whole server only (MONTAGE_CLOUD_ASR_POLAR=1), never per clip by a tick.
    speechConsent: undefined,
    autoFrames, waitWords, onAutoDone: () => setAutoSave(true),
    // the run has started: this browser never starts it again, and the request leaves the document (the saved version cannot re-run it)
    onAutoStart: async () => {
      const at = proj.autoMontage?.at;
      if (!at) return "claimed"; // an old `?auto=claude` link without a stored request
      // whatever the answer, this copy of the document drops the request: a later autosave must not bring it back
      markAutoMontageStarted(project.id, at);
      setProj(({ autoMontage: _a, ...rest }) => { void _a; return rest as MontageDoc; });
      try { return (await api<{ claimed: boolean }>(`/api/video/projects/${project.id}/auto-claim`, { method: "POST", body: { at } })).claimed ? "claimed" : "taken"; }
      catch { return "failed"; }
    },
    // SA onNeedWords: «Смонтировать» with no speech yet recognises it here, in the browser, then the plan call follows
    onNeedWords: () => recognise(proj.speechLanguage === "lv" || proj.speechLanguage === "en" ? proj.speechLanguage : "ru"),
  });

  // ---- plaques on the preview: pick one by a click, drag it by hand (the move is stored as a frame fraction, the export draws the same)
  const [selAnim, setSelAnim] = useState<string | null>(null);
  const selAnimLive = selAnim && mp.anims?.some((a) => a.name === selAnim) ? selAnim : null;
  // what is picked on the timeline (a plaque picked there is also the plaque picked on the frame and in «Вставки»)
  const [tlSelRaw, setTlSel] = useState<TlRef | null>(null);
  const tlSel: TlRef | null = selAnimLive ? { kind: "anim", key: selAnimLive } : tlSelRaw?.kind === "anim" ? null : tlSelRaw;
  const tlSelRef = useRef(tlSel);
  tlSelRef.current = tlSel;
  const pickTl = useCallback((r: TlRef | null) => {
    setTlSel(r);
    setSelAnim(r?.kind === "anim" ? r.key : null);
    if (r?.kind === "anim" || r?.kind === "overlay") setTab("plaques");
  }, []);
  const bandFrac = useMemo(() => bandFractions(captionBand, outSize.height), [captionBand, outSize.height]);
  const bandRef = useRef(bandFrac);
  bandRef.current = bandFrac;
  const { select: claudeSelect, hit: claudeHit, shown: plaquesShown } = claude;
  useEffect(() => { claudeSelect(plaquesShown ? selAnimLive : null); }, [claudeSelect, plaquesShown, selAnimLive]);
  const held = useRef(false);
  const drag = useRef<{ name: string; x: number; y: number; before: MontageDoc; wantX: number; wantY: number; box: Rect | undefined } | null>(null);
  const frac = (e: React.PointerEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  const onCanvasDown = (e: React.PointerEvent) => {
    if (!plaquesShown) return;
    held.current = true;
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    const start = frac(e), before = histRef.current.present;
    void claudeHit(start.x, start.y).then((name) => {
      const a = histRef.current.present.anims?.find((x) => x.name === name);
      if (!name || !a) { setSelAnim(null); return; }
      setSelAnim(name); setTab("plaques");
      if (canWrite && held.current && !a.fullscreen) drag.current = { name, x: start.x, y: start.y, before, wantX: 0, wantY: 0, box: a.box ?? a.layer };
    });
  };
  const onCanvasMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const now = frac(e);
    // the plaque follows the pointer from where the drag began; where the caption band or the frame stops it, it catches up when the pointer comes back
    const c = clampMove(d.box, { dx: now.x - d.x - d.wantX, dy: now.y - d.y - d.wantY }, bandRef.current);
    if (!c.dx && !c.dy) return;
    d.wantX += c.dx; d.wantY += c.dy;
    if (d.box) d.box = { ...d.box, x: d.box.x + c.dx, y: d.box.y + c.dy };
    setHist((h) => setLive(h, moveAnim(h.present, d.name, c.dx, c.dy)));
  };
  // double click on a plaque's text: edit that text in place (B5, as in Social Assist)
  const [inlineEdit, setInlineEdit] = useState<TextHit | null>(null);
  const onCanvasDouble = (e: React.MouseEvent) => {
    if (!plaquesShown || !canWrite) return;
    const r = e.currentTarget.getBoundingClientRect();
    void claude.textAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height).then((h) => {
      if (!h || !histRef.current.present.anims?.some((a) => a.name === h.name)) return;
      setSelAnim(h.name); setTab("plaques"); setInlineEdit(h);
    });
  };
  const editAnimText = (name: string, key: string, value: string | number) => setProj((d) => ({
    ...d,
    anims: (d.anims ?? []).map((a) => (a.name === name ? { ...a, props: { ...(a.props ?? {}), [key]: value } } : a)),
    // the plan keeps the same props: a later revision starts from the edited text
    ...(d.claude ? { claude: { ...d.claude, animations: d.claude.animations.map((a) => (a.name === name ? { ...a, props: { ...a.props, [key]: value } } : a)) } } : {}),
  }));
  const onCanvasUp = () => {
    held.current = false;
    const d = drag.current; drag.current = null;
    if (d) setHist((h) => commitSince(h, d.before));
  };

  // ---- save
  const savingRef = useRef<Promise<number | null> | null>(null);
  const save = useCallback(async (opts: { note?: string; source?: string; aiRunId?: string; doc?: MontageDoc } = {}): Promise<number | null> => {
    if (!canWrite) return saved.version;
    if (savingRef.current) await savingRef.current;
    const d = opts.doc ?? hist.present;
    const run = (async () => {
      setSaving(true);
      try {
        const r = await api<{ version: number; changed: boolean }>(`/api/video/projects/${project.id}/versions`, {
          method: "POST", body: { doc: d, baseVersion: savedRef.current.version, source: opts.source ?? "edit", note: opts.note ?? null, aiRunId: opts.aiRunId ?? null },
        });
        setSaved({ doc: d, version: r.version });
        savedRef.current = { doc: d, version: r.version };
        return r.version;
      } catch (e) { say(errorMessage(e), "bad"); return null; } finally { setSaving(false); savingRef.current = null; }
    })();
    savingRef.current = run;
    return run;
  }, [canWrite, hist.present, project.id, saved.version, say]);
  const savedRef = useRef(saved);
  savedRef.current = saved;

  // an automatic montage (`?auto=claude`) is stored as a version as soon as it is in the project: the owner opens a finished reel
  const [autoSave, setAutoSave] = useState(false);
  useEffect(() => {
    if (!autoSave) return;
    setAutoSave(false);
    void save({ doc: hist.present, source: "ai_plan", note: "Автомонтаж" }).then((v) => { if (v !== null) say(tl("montage.auto.saved"), "ok"); });
  }, [autoSave, hist.present, save, say]);

  // autosave: 20 s after the last change (explicit «Сохранить версию» adds a note)
  useEffect(() => {
    if (!canWrite || !dirty) return;
    const id = setTimeout(() => { void save({ source: "edit", note: "Автосохранение" }); }, 20_000);
    return () => clearTimeout(id);
  }, [canWrite, dirty, hist.present, save]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // ---- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); setHist((h) => (e.shiftKey ? histRedo(h) : histUndo(h))); }
      else if (e.key === " " && !(el instanceof HTMLButtonElement)) { e.preventDefault(); toggle(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && canWrite) {
        // the item picked on the timeline or on the frame goes; captions are removed in «Текст и вырезы»
        const sel = tlSelRef.current;
        if (!sel || sel.kind === "card") return;
        e.preventDefault();
        setHist((h) => commit(h, removeItem(h.present as never, sel) as MontageDoc));
        setTlSel(null); setSelAnim(null);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        // one frame (1/30 s), a second with Shift
        if (el?.getAttribute("role") === "slider") return;
        e.preventDefault();
        const v = videoRef.current;
        if (v) { v.pause(); seekSource(v.currentTime + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 1 / 30)); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, canWrite, seekSource]);

  const ed: Ed = {
    project, proj, mp, setProj, undo: () => setHist(histUndo), redo: () => setHist(histRedo), canUndo: canUndo(hist), canRedo: canRedo(hist),
    t, seekSource, seekOutput, playRange, canWrite, ai, brand, brandStyle, file, audio, analysis, audioState, asr, recognise, music, setMusic, musicLoading: musicState.loading, musicError: musicState.error, say,
    save, savedVersion: saved.version, dirty, saving, outDur, map, replaceDoc: (d: MontageDoc) => setHist((h) => commit(h, d)),
    selAnim: selAnimLive, setSelAnim, plaquesShown, captionBand: bandFrac,
    projectId: project.id, claudeLayer: claude.active ? claude.prepareExport : undefined, reportExport: claude.reportExport,
  };

  const outT = map ? (sourceToOutput(map, Math.min(t, mp.duration - 1e-6)) ?? 0) : t;
  const dips = useMemo(() => dipOutputSpans(proj), [proj]);
  const muted = useMemo(() => mutedOutputSpans(proj), [proj]);
  useMusicPreview({ music, settings: proj.music, map, duration: mp.duration, speech: analysis?.spans, dips, mute: muted, playing, outT });
  const aspect = `${size.w} / ${size.h}`;

  return (
    <div className="space-y-3" data-testid="video-editor">
      <div className="flex flex-wrap items-center gap-2">
        {canWrite ? (
          <input className="input !w-auto min-w-[200px] flex-1 !font-semibold" aria-label="Название ролика" value={title} maxLength={120}
            onChange={(e) => setTitle(e.target.value)} onBlur={() => { if (title.trim() && title !== project.title) void api(`/api/video/projects/${project.id}`, { method: "PATCH", body: { title } }).catch((e) => say(errorMessage(e), "bad")); }} />
        ) : <h2 className="h2 flex-1">{title}</h2>}
        <button type="button" className="btn-ghost min-h-[40px]" onClick={ed.undo} disabled={!ed.canUndo} aria-label="Отменить" title="Отменить (Ctrl+Z)">↶</button>
        <button type="button" className="btn-ghost min-h-[40px]" onClick={ed.redo} disabled={!ed.canRedo} aria-label="Вернуть" title="Вернуть (Ctrl+Shift+Z)">↷</button>
        <span className={clsx("chip", dirty ? "bg-warn/10 text-warn-text" : "bg-ok/10 text-ok-text")} data-testid="save-state" aria-live="polite">{saving ? "Сохраняю…" : dirty ? "Есть несохранённые правки" : `Версия ${saved.version} сохранена`}</span>
        {canWrite && <button type="button" className="btn-primary min-h-[40px]" disabled={!dirty || saving} onClick={() => void save({ note: "Сохранено вручную" })}>Сохранить версию</button>}
      </div>
      {!canWrite && <div className="card p-3 text-sm text-muted">{project.archived ? "Проект в архиве." : "У вас только просмотр: монтировать могут менеджер, владелец и SMM."}</div>}
      {msg && <div role={msg.tone === "bad" ? "alert" : "status"} className={clsx("card flex items-start gap-2 p-3 text-sm", msg.tone === "bad" ? "border-bad/40 text-bad-text" : msg.tone === "ok" ? "text-ok-text" : "text-ink")}>
        <span className="flex-1">{msg.text}</span><button type="button" className="btn-quiet !px-1.5 !py-0" aria-label="Закрыть" onClick={() => setMsg(null)}><Icon name="x" className="h-4 w-4" /></button>
      </div>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <div className="space-y-3 lg:sticky lg:top-[68px] lg:self-start">
          <div className="card overflow-hidden p-0">
            <div className="relative mx-auto w-full bg-ink" style={{ aspectRatio: aspect, maxHeight: "68vh" }}>
              {fileState === "ready" ? (
                <>
                  <video ref={videoRef} src={url ?? undefined} className="hidden" playsInline preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} data-testid="video-el"
                    onError={() => say("Браузер не смог воспроизвести этот файл.", "bad")} />
                  <canvas ref={canvasRef} width={size.w} height={size.h} className="h-full w-full object-contain" data-testid="video-canvas" role="img" aria-label="Предпросмотр ролика с титрами"
                    style={plaquesShown ? { touchAction: "none" } : undefined} onPointerDown={onCanvasDown} onPointerMove={onCanvasMove} onPointerUp={onCanvasUp} onPointerCancel={onCanvasUp} onDoubleClick={onCanvasDouble} />
                  {/* Анимации Claude: песочница точно поверх кадра (тот же формат, по центру) */}
                  <div className="pointer-events-none absolute inset-0 grid place-items-center"><div className="relative h-full max-w-full" style={{ aspectRatio: aspect }}>{claude.overlay}
                    {inlineEdit && (() => {
                      const a = mp.anims?.find((x) => x.name === inlineEdit.name);
                      if (!a) return null;
                      const cur = a.props?.[inlineEdit.key];
                      const value = String(cur ?? "");
                      const w = Math.min(0.92, Math.max(0.42, inlineEdit.w + 0.08)), cx = inlineEdit.x + inlineEdit.w / 2;
                      const frameH = canvasRef.current?.getBoundingClientRect().height ?? 600;
                      return (
                        <textarea className="pointer-events-auto absolute rounded-md border-2 border-primary bg-white/95 p-1 font-semibold leading-tight text-ink shadow-lg" autoFocus value={value}
                          aria-label={tl("montage.inline.aria")} data-testid="inline-edit" rows={Math.max(1, value.split("\n").length)}
                          style={{ left: `${Math.min(1 - w, Math.max(0, cx - w / 2)) * 100}%`, width: `${w * 100}%`, top: `${Math.max(0, inlineEdit.y - 0.01) * 100}%`, fontSize: Math.max(14, inlineEdit.fs * frameH), textAlign: (["left", "right", "center"].includes(inlineEdit.align) ? inlineEdit.align : "center") as "left" | "right" | "center" }}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => editAnimText(inlineEdit.name, inlineEdit.key, typeof cur === "number" && e.target.value.trim() !== "" && !Number.isNaN(Number(e.target.value)) ? Number(e.target.value) : e.target.value.slice(0, 200))}
                          onKeyDown={(e) => { if ((e.key === "Enter" && !e.shiftKey) || e.key === "Escape") { e.preventDefault(); setInlineEdit(null); } }}
                          onBlur={() => setInlineEdit(null)} />
                      );
                    })()}
                  </div></div>
                </>
              ) : (
                <div className="flex h-full min-h-[300px] flex-col items-center justify-center gap-3 p-6 text-center text-white">
                  {fileState === "loading" ? <p className="text-sm">Ищу видеофайл на этом компьютере…</p> : (
                    <>
                      <Icon name="reel" className="h-8 w-8 opacity-70" />
                      <p className="max-w-[260px] text-sm">{fileState === "mismatch" ? "Выбран не тот файл." : "Видео не загружено на этом устройстве."} {project.sourceName && <>Выберите тот же файл «{project.sourceName}», чтобы смотреть и монтировать.</>}</p>
                      <label className="btn-primary min-h-[44px] cursor-pointer">Подключить файл
                        <input type="file" accept="video/*" hidden data-testid="reattach-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void attach(f, true); }} />
                      </label>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="space-y-2 p-3">
              <div className="flex items-center gap-2">
                <button type="button" className="btn-primary min-h-[44px] min-w-[44px]" onClick={toggle} disabled={fileState !== "ready"} aria-label={playing ? "Пауза" : "Играть"} data-testid="play-btn">{playing ? "❚❚" : "▶"}</button>
                <input type="range" className="h-2 flex-1 accent-primary" min={0} max={Math.max(0.1, outDur)} step={0.05} value={Math.min(outT, outDur)} disabled={fileState !== "ready"}
                  onChange={(e) => seekOutput(Number(e.target.value))} aria-label="Позиция в ролике" />
                <span className="w-[92px] text-right text-xs tabular-nums text-muted" data-testid="clock">{clock(outT)} / {clock(outDur)}</span>
              </div>
              <Timeline doc={proj} mp={mp} map={map} t={t} selected={tlSel} canWrite={canWrite}
                onSelect={pickTl} onSeekOutput={seekOutput}
                onLive={(d) => setHist((h) => setLive(h, d))} onCommit={(before) => setHist((h) => commitSince(h, before))} />
              <TimelineTools ed={ed} selected={tlSel} setSelected={pickTl} onGraphicAdded={() => setTab("plaques")} />
              {audioState === "working" && <p className="text-micro leading-snug text-muted">Анализирую звук…</p>}{asr.busy && <p className="text-micro leading-snug text-muted" data-testid="asr-progress">{asrLabel(asr.progress)}</p>}{asr.error && <p className="text-micro leading-snug text-bad-text">{asr.error}</p>}{audioState === "none" && <p className="text-micro leading-snug text-muted">У ролика нет звука.</p>}
            </div>
          </div>
        </div>

        <div className="min-w-0 space-y-3">
          <nav className="flex flex-wrap gap-x-1 border-b border-line" role="tablist" aria-label="Разделы редактора">
            {TABS.map((x) => (
              <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} data-testid={`tab-${x.id}`} onClick={() => setTab(x.id)}
                className={clsx("-mb-px min-h-[44px] whitespace-nowrap border-b-2 px-3 text-sm font-semibold", tab === x.id ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>{x.label}</button>
            ))}
          </nav>
          {tab === "text" && <TranscriptPanel ed={ed} />}
          {tab === "ai" && <div className="space-y-3">{claude.panel}<BrandSuggestCard ed={ed} /><details className="card p-0"><summary className="cursor-pointer p-4 text-sm font-semibold">Быстрый автомонтаж по шаблонам</summary><div className="p-3 pt-0"><EdlPanel ed={ed} /></div></details></div>}
          {tab === "captions" && <CaptionsPanel ed={ed} />}
          {tab === "plaques" && <PlaquesPanel ed={ed} />}
          {tab === "audio" && <AudioPanel ed={ed} removeMusic={async () => { await deleteFile(musicKey(project.id)); setMusic(null); }} />}
          {tab === "versions" && <VersionsPanel ed={ed} onReverted={async (v: number) => {
            try { const r = await api<{ doc: MontageDoc }>(`/api/video/projects/${project.id}/versions/${v}`); setHist(historyOf(r.doc)); setSaved({ doc: r.doc, version: v }); savedRef.current = { doc: r.doc, version: v }; } catch (e) { say(errorMessage(e), "bad"); }
          }} />}
          {tab === "publish" && <PublishPanel ed={ed} />}
        </div>
      </div>
    </div>
  );
}

function asrLabel(p: AsrProgress | null): string {
  if (!p) return "Распознаю речь в браузере…";
  const pct = Math.round(Math.min(1, Math.max(0, p.progress)) * 100);
  if (p.phase === "download") return `Загружаю модель распознавания (один раз): ${pct}%`;
  if (p.phase === "model-load") return `Готовлю модель: ${pct}%`;
  return "Распознаю речь в браузере…";
}
