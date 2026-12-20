"use client";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { useRouter } from "next/navigation";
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
import { ACCEPTED_VIDEO_EXT, VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { decodeAudio, decodeVideoAudio, speechWave, analyzeAudio, probeVideoFile, probeVideoUrl, type AudioAnalysis, type DecodedAudio } from "@/lib/video-editor/client/media";
import { deleteFile, getFile, musicKey, putFile, sourceKey } from "@/lib/video-editor/client/idb";
import { browserWake, downloadPercent, fetchInParts, readSource, SourceSlowError, sourcePlan, sourceScreen, withTimeout, type DownloadProgress, type SourceFileState } from "@/lib/video-editor/client/source-load";
import { fetchLibraryTrack } from "@/lib/video-editor/client/music";
import { asrErrorMessage, transcribeWords, type AsrProgress } from "@/lib/video-editor/client/asr";
import { cloudCaptionWords, refineCaptionWords, startEarlyTranscript, type CloudAsrConfig } from "@/lib/montage/cloud-asr";
import { CLOUD_ASR_CHUNK_MAX_SEC, CLOUD_ASR_MAX_VIDEO_SEC } from "@/lib/montage/cloud-asr-shared";
import { loadGlossary } from "@/lib/montage/glossary";
import type { Word } from "@/lib/montage/types";
import { withWords } from "@/lib/video-editor/engine";
import { retimeWords } from "@/lib/video-editor/retime";
import { isMontageGenre } from "@/lib/montage/genre-guide";
import { hasServerPlaques, markAutoMontageStarted, pendingAutoMontage } from "@/lib/video-editor/auto-montage";
import { spansClock, type GuardSpan } from "@/lib/montage/asr-guard";
import { speechRegions } from "@/lib/montage/vad-timings";
import { encodeWav } from "@/lib/montage/cloud-asr";
import { CAPTIONS_ONLY_PARAM, newerServerVersion, obtainSpeechWords, serverSourceAsset, serverSpeech, serverWordsOnly, speechPercent, type DeviceResult, type ServerResult, type SpeechOutcome } from "@/lib/video-editor/speech-source";
import { detectLanguage, shownLanguage, speechLanguageOf, switchTrack } from "@/lib/video-editor/caption-text";
import { editorBack } from "@/lib/video-editor/editor-back";
import { speechLogSummary } from "@/lib/video-editor/speech-log-text";
import { LangPairPicker } from "../lang-pair";
import type { MontageInsert } from "@/lib/video-editor/doc";
import { insertAt, rangeAt } from "@/lib/video-editor/timeline";
import { autoStartsCaptions, CAPTION_LANG_PARAM, editorPair, isLang, needsTranslation, readLangPair, saveLangPair, SPEECH_LANG_PARAM, type CapLangCode, type LangPair } from "@/lib/video-editor/caption-langs";
import { applyTranslation, fetchTranslation } from "./translate-doc";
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
import { CaptionList, InsertPicker, SelectionInspector, TimelineToolbar, newInsertId, type PoolCard } from "./timeline-tools";
import { AutoRunDialog } from "./auto-run";
import type { ExportState } from "./panel-publish";
import type { AutoPhase } from "@/lib/video-editor/editor-ui";
import { docWithPlan, editorKey, keyTarget, removeTimelineItem, tabForSelection } from "@/lib/video-editor/editor-ui";
import "./editor-layout.css";
import { dipOutputSpans, mutedOutputSpans, type TlRef } from "@/lib/video-editor/timeline";
import { previewFrame, previewMedia, type PreviewMedia } from "@/lib/video-editor/client/inserts";
import { fitInsertsToCuts, insertAlpha } from "@/lib/video-editor/broll";
import { useMusicPreview } from "@/lib/video-editor/client/music-preview";
import { t as tl } from "@/i18n";
import { useConfirm } from "@/components/ui/confirm";

/** The canvas draws with the brand fonts: load the bundled families of the style (the paint loop redraws once they arrive). */
function useStyleFonts(fontFamily: string) {
  useEffect(() => {
    for (const fam of styleFamilies({ fontFamily })) { void loadBundledFace(fam, 400); void loadBundledFace(fam, 700); }
  }, [fontFamily]);
}

/** Side tabs (SA: «Титры», «Графика», «Стиль», «Автомонтаж»; the panel keeps its own seven sections, short names, full name in the tooltip). */
const TABS = [
  { id: "text", label: () => tl("montage.ed.tab.text"), full: () => tl("montage.ed.tab.textFull") }, { id: "ai", label: () => tl("montage.ed.tab.ai"), full: () => tl("montage.ed.tab.ai") },
  { id: "captions", label: () => tl("montage.ed.tab.captions"), full: () => tl("montage.ed.tab.captionsFull") }, { id: "plaques", label: () => tl("montage.ed.tab.plaques"), full: () => tl("montage.ed.tab.plaquesFull") },
  { id: "audio", label: () => tl("montage.ed.tab.audio"), full: () => tl("montage.ed.tab.audio") }, { id: "versions", label: () => tl("montage.ed.tab.versions"), full: () => tl("montage.ed.tab.versions") },
  { id: "publish", label: () => tl("montage.ed.tab.publish"), full: () => tl("montage.ed.tab.publishFull") },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function Editor({ project, doc, canWrite, ai, brand, brandStyle, sourceUrl, referenceEnabled, cloudAsr }: EditorProps) {
  const [hist, setHist] = useState<History<MontageDoc>>(() => historyOf(doc));
  const [saved, setSaved] = useState<{ doc: MontageDoc; version: number }>({ doc, version: project.currentVersion });
  // ?revise=… from the post page: open «Автомонтаж» with the request in the edit box (only the parts it names will change)
  // The automatic montage the owner already asked for: stored in the project by «Ролик из материалов» (`doc.autoMontage`), so it runs
  // on any link that opens the project the first time (07.12: opened from the list or «Открыть в редакторе», the owner had to press
  // «Смонтировать» and guess a genre). `?auto=claude` (older links) still works. Started once per project on this browser.
  const [pending] = useState(() => pendingAutoMontage(doc, project.id, canWrite));
  // a project whose plaques the server build already made (owner 12.12) never runs the browser montage, whatever the link says
  const [autoClaude] = useState(() => Boolean(pending) || (!hasServerPlaques(doc) && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("auto") === "claude"));
  const [autoReq] = useState(() => (pending?.request ?? (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("req") ?? "")).slice(0, 2000)); // whole: «Автомонтаж» splits it into own text + style (initialMontageBrief)
  // SA MG7: the genre picked on a Reels idea (`?genre=`) or by the director of «Ролик из материалов» is preselected
  const [initialGenre] = useState(() => { const g = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("genre"); return isMontageGenre(g) ? g : pending?.genre; });
  const [reviseText] = useState(() => (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("revise") ?? "").slice(0, 2000));
  const [autoFrames] = useState(() => Boolean(pending?.frames) || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("frames") === "1"));
  // «Только титры» (start screen, post page, a pool video): `?captions=1` — the editor opens on «Титры», gets the words by itself and
  // builds the brand captions; no AI call, no plaques, b-roll or zooms. Never together with a stored automatic montage.
  const [captionsOnly] = useState(() => !autoClaude && typeof window !== "undefined" && new URLSearchParams(window.location.search).get(CAPTIONS_ONLY_PARAM) === "1");
  // review 08.12: the recognition starts by itself only when the link names BOTH languages (the start screen's switches); the post page,
  // a pool card or «Ролик из видео» open «Титры» with the switches and «Сделать титры» — the language is never guessed
  const [autoCaptions] = useState(() => captionsOnly && autoStartsCaptions(window.location.search));
  // the tab the person was on survives a reload (invariant 2); a link that asks for a tab (revise, automatic montage, captions) wins
  const tabKey = `gp-ed-tab:${project.id}`;
  const firstTab: Tab = reviseText || autoClaude ? "ai" : captionsOnly ? "captions" : ((): Tab => {
    try { const v = typeof window === "undefined" ? null : sessionStorage.getItem(tabKey); return TABS.some((x) => x.id === v) ? (v as Tab) : "text"; } catch { return "text"; }
  })();
  const [tab, setTab] = useState<Tab>(firstTab);
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([firstTab]));
  useEffect(() => { try { sessionStorage.setItem(tabKey, tab); } catch { /* private mode */ } }, [tab, tabKey]);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad" | "info"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(project.title);
  /** own material dropped on the editor / picked from the computer: uploading to «Материалы», then cut as b-roll (P1-6) */
  const [dropUp, setDropUp] = useState<{ name: string; pct: number; phase: "upload" | "clip" } | null>(null);

  // ---- source file (stays in the browser)
  const [file, setFile] = useState<File | null>(null);
  const [fileState, setFileState] = useState<SourceFileState>("loading");
  /** the server copy streamed by the player (owner 12.12: it plays at once; the whole file comes in the background) */
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  // once the player streams the server copy it stays on it: the background file never swaps the video under the person's hands
  const url = streamUrl ?? fileUrl;
  /** the background download of the server copy (null: none running) — «Загружаю видео с сервера · 45 %» */
  const [download, setDownload] = useState<(DownloadProgress & { error?: string }) | null>(null);
  const [sourceError, setSourceError] = useState("");
  const [loadKey, setLoadKey] = useState(0);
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
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const say = useCallback((text: string, tone: "ok" | "bad" | "info" = "info") => setMsg({ tone, text }), []);

  const setProj = useCallback((fn: (p: MontageDoc) => MontageDoc) => {
    if (!canWrite) { say("У вас только просмотр: правки недоступны.", "bad"); return; }
    setHist((h) => {
      const next = fn(h.present);
      // the cuts changed (words cut in «Текст и вырезы», a range on the timeline, the plan): b-roll never runs across a cut
      return commit(h, next.cuts !== h.present.cuts && next.inserts?.length ? { ...next, inserts: fitInsertsToCuts(next.inserts, next.cuts) } : next);
    });
  }, [canWrite, say]);

  // ---- load the file: the copy in this browser (a ≤2 s shortcut), else the server copy streamed at once + downloaded in the background
  const uploadedSrc = useRef(false);
  const fileRef = useRef<File | null>(null);
  fileRef.current = file;
  /** the steps that need the whole file (sound, speech, frames, export) wait here while the server copy downloads */
  const fileWaiters = useRef(new Set<(f: File | null) => void>());
  const comingRef = useRef(false);
  const settleWaiters = useCallback((f: File | null) => { const ws = [...fileWaiters.current]; fileWaiters.current.clear(); for (const w of ws) w(f); }, []);
  const needFile = useCallback((signal?: AbortSignal): Promise<File | null> => {
    if (fileRef.current) return Promise.resolve(fileRef.current);
    if (!comingRef.current) return Promise.resolve(null);
    return new Promise((resolve) => {
      const w = (f: File | null) => { signal?.removeEventListener("abort", onAbort); resolve(f); };
      const onAbort = () => { fileWaiters.current.delete(w); resolve(null); };
      fileWaiters.current.add(w);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }, []);
  useEffect(() => { if (file) settleWaiters(file); }, [file, settleWaiters]);
  useEffect(() => () => settleWaiters(null), [settleWaiters]);
  const bgLoad = useRef<AbortController | null>(null);
  const attach = useCallback(async (f: File, remember: boolean, signal?: AbortSignal) => {
    try {
      // a probe that never answers (a tab woken from sleep) must not keep «Ищу видеофайл…» forever; an abort the editor itself caused
      // (the load effect ran again) ends here silently, a time limit in a hidden tab reads again (readSource)
      const m = await readSource((sig) => probeVideoFile(f, sig), { signal, wake: browserWake, slowMessage: tl("montage.ed.sourceSlow") });
      if (!m) return;
      if (Math.abs(m.duration - doc.duration) > Math.max(0.5, doc.duration * 0.02)) { setFileState("mismatch"); say(`Длительность файла ${m.duration.toFixed(1)} с, а в проекте ${doc.duration.toFixed(1)} с. Это другой ролик.`, "bad"); return; }
      if (f.size > VIDEO_LIMITS.maxBytes) { say("Файл больше 300 МБ.", "bad"); return; }
      // a file the person picked replaces the server copy on this page: the stream and its background download stop
      bgLoad.current?.abort(); bgLoad.current = null; comingRef.current = false;
      setStreamUrl(null); setDownload(null); setSourceError("");
      // the copy in this browser is a shortcut for next time: never waited for (IndexedDB can hang after a sleep)
      if (remember) void putFile(sourceKey(project.id), f);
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
    } catch (e) {
      if (signal?.aborted) return;
      const why = e instanceof SourceSlowError ? e.message : errorMessage(e);
      setFileState(sourceUrl ? "failed" : "missing"); if (sourceUrl) setSourceError(why); say(why, "bad");
    }
  }, [doc.duration, project.id, project.business, sourceUrl, canWrite, say]);
  const attachRef = useRef(attach);
  attachRef.current = attach;
  useEffect(() => {
    // owner 12.12: a server-built reel (`?source=`, the project's pool video) PLAYS AT ONCE from the server address (range requests, the
    // browser buffers as it goes) — never «Ищу видеофайл на этом компьютере…», never «Подключить файл». The copy in this browser wins only
    // if it answers within ~2 s (lib/video-editor/client/source-load.ts). The whole file downloads in the background, resuming after a
    // sleep or a network loss; the steps that need it wait for it (needFile) with «Загружаю видео с сервера · N %».
    const ac = new AbortController();
    const plan = sourcePlan(sourceUrl);
    setSourceError("");
    void (async () => {
      const local = await withTimeout(getFile(sourceKey(project.id)).catch(() => null), plan.localWaitMs, null);
      if (ac.signal.aborted) return;
      if (local) { void attachRef.current(local, false, ac.signal); return; }
      if (!plan.stream) { setFileState("missing"); return; }
      const src = plan.stream;
      bgLoad.current = ac;
      comingRef.current = true;
      setDownload({ loaded: 0, total: null, retrying: false });
      let gone = "", failed = 0, streamed = false;
      // the player: the server address as soon as its metadata is read; a failed read is tried again (the download below may say 410)
      void (async () => {
        for (let round = 0; !ac.signal.aborted && !fileRef.current; round++) {
          try {
            // 30 s per read (AbortSignal.any is too new for Safari 16)
            const one = new AbortController();
            const stop = () => one.abort();
            ac.signal.addEventListener("abort", stop, { once: true });
            const t = setTimeout(stop, 30_000);
            const m = await probeVideoUrl(src, one.signal).finally(() => { clearTimeout(t); ac.signal.removeEventListener("abort", stop); });
            if (ac.signal.aborted || fileRef.current) return;
            streamed = true;
            setMeta({ width: m.width, height: m.height }); setStreamUrl(src); setFileState("ready");
            return;
          } catch {
            if (ac.signal.aborted) return;
            await new Promise((r) => setTimeout(r, Math.min(30_000, 2000 * 2 ** Math.min(round, 4))));
          }
        }
      })();
      const blob = await fetchInParts(src, { signal: ac.signal, wake: browserWake, persistent: true, onGone: (m) => { gone = m || tl("montage.ed.sourceGone"); }, onFail: (st) => { failed = st; }, onProgress: (p) => setDownload(p) });
      if (ac.signal.aborted) return;
      comingRef.current = false;
      if (bgLoad.current === ac) bgLoad.current = null;
      // a pool original lost on the server (410): its human text («файл потерян на сервере — пришлите его в бота заново»), not a picker
      if (gone) { ac.abort(); setDownload(null); setStreamUrl(null); setFileState("gone"); setSourceError(gone); say(gone, "bad"); settleWaiters(null); return; }
      if (!blob) {
        const why = tl("montage.ed.sourceFailed", { status: failed || "?" });
        setDownload((d) => ({ loaded: d?.loaded ?? 0, total: d?.total ?? null, retrying: false, error: why }));
        setFileState((s) => (s === "ready" ? s : "failed")); setSourceError(why); settleWaiters(null);
        return;
      }
      const f = new File([blob], project.sourceName || "source.mp4", { type: blob.type || "video/mp4" });
      // the copy in this browser is the shortcut for next time (never waited for)
      void putFile(sourceKey(project.id), f);
      setFile(f); setDownload(null);
      // the stream never opened (an old browser, the metadata read kept failing): the downloaded file opens the player
      // (an abort is never the end here: a hidden tab defers the read, it is read again — only a real answer shows «Загрузить снова»)
      if (!streamed) void readSource((sig) => probeVideoFile(f, sig), { signal: ac.signal, wake: browserWake, slowMessage: tl("montage.ed.sourceSlow") })
        .then((m) => { if (m && !ac.signal.aborted) { setMeta({ width: m.width, height: m.height }); setFileState("ready"); } },
          (e) => { if (!ac.signal.aborted) { setFileState("failed"); setSourceError(e instanceof SourceSlowError ? e.message : errorMessage(e)); } });
    })();
    return () => { ac.abort(); comingRef.current = false; };
  }, [project.id, project.sourceName, sourceUrl, say, settleWaiters, loadKey]);

  /** the streamed player failed (network): the whole file, once downloaded, replaces the server address */
  const streamBroken = useRef(false);
  useEffect(() => { if (file && streamBroken.current) { streamBroken.current = false; setStreamUrl(null); } }, [file]);
  useEffect(() => {
    if (!file) return;
    const u = URL.createObjectURL(file);
    setFileUrl(u);
    return () => { URL.revokeObjectURL(u); setFileUrl(null); };
  }, [file]);

  /** what the frame shows without a player; «Подключить файл» only for a project with no server copy */
  const screen = sourceScreen({ server: !!sourceUrl, state: fileState });
  const dlPct = downloadPercent(download);
  const sourceLine = !download ? "" : download.error ? download.error
    : download.retrying ? tl("montage.ed.sourceRetrying", { pct: dlPct ?? 0 })
    : dlPct === null ? tl("montage.ed.sourceOpening") : tl("montage.ed.sourceLoading", { pct: dlPct });

  // ---- audio: decode + analyse in the background (the player does not wait for it)
  useEffect(() => {
    if (!file) return;
    let live = true;
    setAudioState("working");
    void (async () => {
      const a = await decodeVideoAudio(file);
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
  const [asr, setAsr] = useState<AsrState>({ busy: false, progress: null, error: "" });
  // «Язык видео» / «Язык титров» (owner 08.12): picked before «Сделать титры»; the speech is recognised in its own language, captions in
  // another language are translated right after. Start screen's pick (`?capLang=`, this browser's last pair of the business) → the project.
  // F3 (09.12): the speech language must be the person's choice before anything recognises speech. A project made from a post got
  // post.language as its speech language (an LV post with Russian speech was recognised as Latvian on the automatic path). Confirmed =
  // picked in this editor before (`doc.speechLanguageConfirmed`), or both languages in the link (start screen), or words already there.
  const [speechOk] = useState(() => Boolean(doc.speechLanguageConfirmed) || doc.words.length > 0 || (typeof window !== "undefined" && autoStartsCaptions(window.location.search)));
  // the automatic montage waits for one press on the language card (prefilled), instead of recognising a guessed language
  const [langGate, setLangGate] = useState(() => autoClaude && !doc.claude && canWrite && !speechOk);
  const gateCaptions = useRef<CapLangCode | undefined>(undefined);
  // a pressed «Смонтировать» (AI montage tab) with no words and an unconfirmed speech language waits here for the same gate card
  const manualGate = useRef<((pair: LangPair) => void) | null>(null);
  const [langPair, setLangPairRaw] = useState<LangPair>(() => !speechOk && !(typeof window !== "undefined" && new URLSearchParams(window.location.search).get(SPEECH_LANG_PARAM)) ? (() => {
    // unconfirmed: «Язык видео» = this business's remembered pick (else the seeded language), «Язык титров» = the post's / start screen's language
    const stored = readLangPair(project.business);
    const speech = stored?.speech ?? doc.speechLanguage ?? "ru";
    return { speech, captions: pending?.captionLanguage ?? doc.speechLanguage ?? stored?.captions ?? speech };
  })() : editorPair({
    stored: readLangPair(project.business),
    urlSpeech: typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(SPEECH_LANG_PARAM),
    urlCaptions: typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(CAPTION_LANG_PARAM),
    docSpeech: doc.speechLanguage, docCaptions: shownLanguage(doc as never) ?? doc.captionLanguage, hasWords: doc.words.length > 0,
  }));
  const langPairRef = useRef(langPair);
  langPairRef.current = langPair;
  /**
   * The ONE language control of the editor (P0-4, 09.12). Before the captions: the pair the next «Сделать титры» runs with. With captions
   * on screen: a new «Язык титров» switches to that language at once — a stored track without AI, else a translation of the ready captions
   * (the words are never erased, never recognised again); a new «Язык видео» waits for «Сделать титры заново» (the hint says so).
   */
  const setLangPair = useCallback((p: LangPair) => {
    const prev = langPairRef.current;
    setLangPairRaw(p); langPairRef.current = p; saveLangPair(project.business, p);
    if (p.captions !== prev.captions && p.speech === prev.speech) void switchCaptionsRef.current(p.captions);
  }, [project.business]);
  const switchCaptionsRef = useRef<(to: CapLangCode) => Promise<void>>(async () => undefined);
  /** the captions were recognised but their translation failed: the message and «Перевести ещё раз» (translation only) */
  const [translateError, setTranslateError] = useState<{ to: CapLangCode; message: string } | null>(null);
  const asrRun = useRef<AbortController | null>(null);
  // Polar: the owner's server switch only (an old stored consent tick from before 06.12 does not open the cloud)
  const cloudOn = Boolean(cloudAsr?.enabled) && (project.business !== "polar" || cloudAsr?.polarAllowed === true);
  /** The browser step (SA recognize): Whisper on this computer, the cloud text where the cloud gate allows it. Never throws. */
  const [speechLog, setSpeechLog] = useState<string[]>([]);
  const [speechHoles, setSpeechHoles] = useState<GuardSpan[]>([]);
  const recogniseOnDevice = useCallback(async (file: File, lang: "lv" | "ru" | "en", ctl: AbortController, log?: (line: string) => void): Promise<DeviceResult> => {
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
        words = await transcribeWords(file, lang, timingsOnly ? "base" : lang === "lv" ? "large-v3-turbo" : "small", (p) => setAsr((a) => ({ ...a, progress: p, since: a.progress?.phase === p.phase ? a.since : Date.now() })), ctl.signal, (w) => {
          wave = w;
          if (cloudOn && dur <= CLOUD_ASR_MAX_VIDEO_SEC) early = startEarlyTranscript(w, { config, brandId: "", language: lang, terms, signal: ctl.signal });
        }, { log });
      } catch (e) {
        if (ctl.signal.aborted || !cloudOn || dur > CLOUD_ASR_MAX_VIDEO_SEC) throw e;
        // SA CAP-IOS: no WebGPU or the on-device model failed — the text comes from the server, timings estimated from loudness
        const w = wave ?? await speechWave(file);
        words = await cloudCaptionWords(w, { config, brandId: "", language: lang, terms, signal: ctl.signal });
      }
      const waveNow = wave as Float32Array | null;
      if (cloudOn && waveNow && words.length && dur <= CLOUD_ASR_MAX_VIDEO_SEC) {
        const refined = await refineCaptionWords(words, waveNow, { config, brandId: "", language: lang, terms, signal: ctl.signal, early }).catch(() => null);
        if (refined) words = refined.words;
        else say("Точный текст титров сейчас недоступен: титры по распознаванию в браузере, проверьте слова.", "info");
      }
      return { words };
    } catch (e) {
      return { error: e, aborted: ctl.signal.aborted };
    }
  }, [cloudOn, project.id, project.business, doc.duration, say]);
  // the pool video behind this project (on our server): its stored words are used first, and the server recognises it when this browser cannot
  const serverAsset = serverSourceAsset(sourceUrl, proj.sourceAssetId);
  // lead 09.12: a project the server build made (or one whose server speech job runs) gets its words from our server only on the
  // automatic paths — fixed when the editor opens (the automatic montage drops `autoMontage` from the document as it starts)
  const serverOnly = useRef(serverWordsOnly(doc, { serverAsset: serverSourceAsset(sourceUrl, doc.sourceAssetId) }));
  /**
   * The words of the video, from wherever they can come (lib/video-editor/speech-source.ts): stored server words → this browser →
   * our server. They become the brand captions at once (withWords groups them into cards). `fresh`: skip the stored words («заново»).
   */
  /**
   * The server saved the captions as a version of the project itself (08.12: the owner may close the tab). Nothing edited here since the
   * last save: the editor takes that version as it is. Unsaved edits here: the words go in locally and the next autosave builds on the
   * server's version (no 409, no lost edits).
   */
  const adoptServerVersion = useCallback(async (version: number, heard: Word[], lang: "lv" | "ru" | "en") => {
    const clean = histRef.current.present === savedRef.current.doc;
    if (clean) {
      try {
        const r = await api<{ doc: MontageDoc }>(`/api/video/projects/${project.id}/versions/${version}`);
        setHist(historyOf(r.doc)); setSaved({ doc: r.doc, version }); savedRef.current = { doc: r.doc, version };
        return;
      } catch { /* falls back to the local words below */ }
    }
    // unsaved edits here: the server's captions (maybe translated, the spoken words in `raw`) go into them; the rest stays
    const server = await api<{ doc: MontageDoc }>(`/api/video/projects/${project.id}/versions/${version}`).then((r) => r.doc, () => null);
    if (server) setHist((h) => commit(h, { ...h.present, words: server.words, cards: server.cards, speechLanguage: server.speechLanguage, captionLanguage: server.captionLanguage, tracks: server.tracks, anims: server.anims ?? h.present.anims, captionOmittedWordIds: [] }));
    else setHist((h) => commit(h, { ...withWords(toProject(h.present), retimeWords(heard, h.present.words, lang).words, lang), captionLanguage: lang } as MontageDoc));
    setSaved((x) => ({ ...x, version })); savedRef.current = { ...savedRef.current, version };
  }, [project.id]);
  /**
   * `lang`: the language SPOKEN in the video — every engine recognises in it (never the brand's default). `captions`: another language =
   * the server translates the captions right after the recognition (same job, the tab may be closed); the outcome says whether it did.
   */
  const getWords = useCallback(async (lang: "lv" | "ru" | "en", opts: { fresh?: boolean; captions?: CapLangCode; serverOnly?: boolean } = {}): Promise<SpeechOutcome & { translation?: { done: boolean; error?: string }; built?: MontageDoc }> => {
    if (asrRun.current) return { kind: "stopped" };
    const ctl = new AbortController();
    asrRun.current = ctl;
    // the server copy may still be downloading (owner 12.12): the words wait for the whole file — «Жду видео с сервера…» with its percent
    let file = fileRef.current;
    if (!file) {
      if (!comingRef.current) { asrRun.current = null; return { kind: "stopped" }; }
      setAsr({ busy: true, progress: null, error: "", since: Date.now(), source: true });
      file = await needFile(ctl.signal);
      if (!file) { asrRun.current = null; setAsr({ busy: false, progress: null, error: "" }); return { kind: "stopped" }; }
    }
    const src: File = file;
    const captions = opts.captions && opts.captions !== lang ? opts.captions : undefined;
    let translation: { done: boolean; error?: string } | undefined;
    let built: MontageDoc | undefined;
    setAsr({ busy: true, progress: null, error: "", since: Date.now(), speech: lang, captions, ...(opts.serverOnly ? { wait: true } : {}) });
    setSpeechHoles([]);
    const lines: string[] = [];
    const log = (line: string) => { lines.push(line); setSpeechLog([...lines]); };
    const base = `/api/video/projects/${project.id}/speech`;
    const asset = serverAsset;
    try {
      // the clip's sound, 16 kHz mono: the VAD here (the coverage check) and the WAV for our server (never the video)
      let wave: Float32Array | null = null;
      try { wave = await speechWave(src); } catch (e) { log(`sound: not decoded here — ${String((e as Error)?.message ?? e).slice(0, 120)}`); }
      const regions = wave ? speechRegions(wave, 16_000) : undefined;
      const wav = wave && wave.length / 16_000 <= VIDEO_LIMITS.maxServerSpeechSeconds ? encodeWav(wave) : null;
      let job = "";
      let serverVersion = 0;
      const out = await obtainSpeechWords({
        noAudio: audioState === "none", duration: doc.duration, regions, log,
        // Polar: the stored whisper.cpp words first (checked); HomeStory: the cloud model with word times is better — straight to the server
        stored: asset && !opts.fresh && project.business === "polar" ? () => api<ServerResult>(`${base}?asset=${asset}&lang=${lang}`, { signal: ctl.signal }) : undefined,
        server: wav ? () => serverSpeech({
          start: async () => {
            const fd = new FormData();
            fd.append("audio", new Blob([wav as BlobPart], { type: "audio/wav" }), "speech.wav");
            fd.append("language", lang);
            // «Сделать титры» sends the pair (the same language too: the caption mark then follows the speech); a re-time sends none
            if (opts.captions) fd.append("captionLanguage", opts.captions);
            if (opts.fresh) fd.append("fresh", "1");
            // Polar: the same consent the «Титры на языке» buttons send for a translation (panel-captions.tsx), nothing more
            if (project.business === "polar") fd.append("consent", "1");
            job = (await api<{ job: string }>(base, { method: "POST", body: fd, signal: ctl.signal })).job;
            return { words: null, running: true };
          },
          state: async () => {
            const r = await api<ServerResult>(`${base}?job=${job}`, { signal: ctl.signal });
            // the server's own progress («Распознаю русскую речь… N%» → «Перевожу титры на латышский…»), and the version it saved the captions in
            if ("running" in r && typeof r.progress === "number") setAsr((a) => ({ ...a, progress: { phase: "transcribe", progress: r.progress! }, phase: r.phase === "translate" || r.phase === "align" || r.phase === "fix" ? r.phase : undefined }));
            if ("version" in r && r.version) serverVersion = r.version;
            if ("words" in r && r.words?.length && captions) translation = r.translated ? { done: true } : { done: false, ...(r.translateError ? { error: r.translateError } : {}) };
            return r;
          }, signal: ctl.signal,
        }) : undefined,
        // server only: never this browser (its Whisper hung a background tab at 93 %)
        device: opts.serverOnly ? undefined : () => recogniseOnDevice(src, lang, ctl, log),
        loopError: tl("montage.speech.loop"),
        deviceError: (e) => asrErrorMessage(e),
        serverError: (e) => tl("montage.speech.serverFailed", { why: errorMessage(e) }),
        onStep: (step) => setAsr((a) => ({ ...a, step, progress: null, since: Date.now() })),
      });
      if (out.kind === "words") {
        const heard: Word[] = out.words.map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: Math.max(w.end, w.start + 0.05) }));
        // the text the project already has (server-corrected, hand-edited, a pasted script) keeps; only its times come from this recognition (SA alignScript)
        if (out.via === "server" && serverVersion) await adoptServerVersion(serverVersion, heard, lang);
        else {
          // words from this browser / stored words: the doc is built here, and a translation (if asked) starts from exactly this doc
          translation = undefined;
          const p = histRef.current.present;
          built = { ...withWords(toProject(p), opts.fresh ? heard : retimeWords(heard, p.words, lang).words, lang), ...(opts.captions || opts.fresh ? { captionLanguage: lang } : {}) } as MontageDoc;
          const doc = built;
          setHist((h) => commit(h, doc));
        }
        setAsr({ busy: false, progress: null, error: "" });
        // speech without words is never silently missing: «не распознано 0:03–0:14 — вставьте текст или повторите»
        if (out.unrecognised?.length) { setSpeechHoles(out.unrecognised); say(tl("montage.speech.holes", { spans: spansClock(out.unrecognised) }), "info"); }
      } else if (out.kind === "silent") setAsr({ busy: false, progress: null, error: tl("montage.speech.silent") });
      else if (out.kind === "failed") setAsr({ busy: false, progress: null, error: out.message });
      else if (out.kind === "running") setAsr({ busy: false, progress: null, error: tl("montage.langs.serverStillRunning") });
      else setAsr({ busy: false, progress: null, error: "" });
      return out.kind === "words" ? { ...out, ...(translation ? { translation } : {}), ...(built ? { built } : {}) } : out;
    } finally { asrRun.current = null; }
  }, [needFile, project.id, project.business, serverAsset, audioState, recogniseOnDevice, setProj, doc.duration, say, adoptServerVersion]);
  const recognise = useCallback(async (lang: "lv" | "ru" | "en") => (await getWords(lang)).kind === "words", [getWords]);
  /**
   * The automatic paths of a server-made project (serverOnly): «Жду распознавание на сервере…». A server job this editor already follows
   * ends first; then the latest version is reloaded (the server may have saved the words since this page loaded); only without words
   * there the server recognises the clip (a running job of the project is followed, never a second one) — never this browser.
   */
  const waitServerWords = useCallback(async (lang: "lv" | "ru" | "en", opts: { captions?: CapLangCode } = {}): Promise<SpeechOutcome & { translation?: { done: boolean; error?: string }; built?: MontageDoc }> => {
    const captions = opts.captions && opts.captions !== lang ? opts.captions : undefined;
    setAsr((a) => (a.busy ? a : { busy: true, progress: null, error: "", step: "server", wait: true, since: Date.now(), speech: lang, captions }));
    while (asrRun.current) await new Promise((ok) => setTimeout(ok, 1000));
    const have = (histRef.current.present.words ?? []).filter((w) => !/^\[.*\]$/u.test(w.text.trim()));
    if (have.length) { setAsr({ busy: false, progress: null, error: "" }); return { kind: "words", words: have, via: "server" }; }
    try {
      const cur = await api<{ project: { currentVersion: number } }>(`/api/video/projects/${project.id}`).then((r) => r.project.currentVersion, () => null);
      const v = newerServerVersion(cur, savedRef.current.version);
      if (v) {
        const d = (await api<{ doc: MontageDoc }>(`/api/video/projects/${project.id}/versions/${v}`)).doc;
        if (d.words?.length) {
          await adoptServerVersion(v, d.words, lang);
          setAsr({ busy: false, progress: null, error: "" });
          return { kind: "words", words: d.words, via: "server" };
        }
      }
    } catch { /* the server's recognition below says what went wrong */ }
    return getWords(lang, { captions: opts.captions, serverOnly: true });
  }, [project.id, adoptServerVersion, getWords]);
  // 08.12: a recognition started earlier (this tab was closed, another device) and still running on the server: the editor shows its
  // progress and takes the captions the server saves into the project when it finishes
  const pickedUp = useRef(false);
  useEffect(() => {
    if (pickedUp.current || !canWrite) return;
    pickedUp.current = true;
    const base = `/api/video/projects/${project.id}/speech`;
    const ctl = new AbortController();
    void (async () => {
      const { job } = await api<{ job: string | null }>(`${base}?active=1`, { signal: ctl.signal }).catch(() => ({ job: null }));
      if (!job) return;
      // a server job of this project is running: its words come from the server — no automatic path recognises in this browser
      serverOnly.current = true;
      if (asrRun.current) return;
      asrRun.current = ctl;
      setAsr({ busy: true, progress: null, error: "", step: "server", wait: true, since: Date.now() });
      try {
        let version = 0;
        let failedTranslation: { to: CapLangCode; message: string } | null = null;
        const r = await serverSpeech({
          start: async () => ({ words: null, running: true }),
          state: async () => {
            const x = await api<ServerResult>(`${base}?job=${job}`, { signal: ctl.signal });
            if ("running" in x && typeof x.progress === "number") setAsr((a) => ({ ...a, progress: { phase: "transcribe", progress: x.progress! }, phase: x.phase === "translate" || x.phase === "align" || x.phase === "fix" ? x.phase : undefined, speech: x.speechLanguage, captions: x.captionLanguage !== x.speechLanguage ? x.captionLanguage : undefined }));
            // the switches show the pair this job really runs with
            if ("speechLanguage" in x && isLang(x.speechLanguage) && isLang(x.captionLanguage) && (langPairRef.current.speech !== x.speechLanguage || langPairRef.current.captions !== x.captionLanguage)) {
              const p = { speech: x.speechLanguage, captions: x.captionLanguage }; setLangPairRaw(p); langPairRef.current = p;
            }
            if ("log" in x && x.log) setSpeechLog(x.log);
            if ("version" in x && x.version) version = x.version;
            if ("translateError" in x && x.translateError && x.captionLanguage) failedTranslation = { to: x.captionLanguage, message: x.translateError };
            return x;
          }, signal: ctl.signal,
        });
        if ("words" in r && r.words?.length && version) {
          const lang = r.speechLanguage ?? (proj.speechLanguage === "lv" || proj.speechLanguage === "en" ? proj.speechLanguage : "ru");
          setTranslateError(failedTranslation);
          await adoptServerVersion(version, r.words.map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: w.end })), lang);
          if (r.unrecognised?.length) setSpeechHoles(r.unrecognised);
          say(tl("montage.capOnly.ready"), "ok");
        }
        setAsr({ busy: false, progress: null, error: "" });
      } catch (e) { setAsr({ busy: false, progress: null, error: (e as { name?: string })?.name === "AbortError" ? "" : errorMessage(e) }); }
      finally { if (asrRun.current === ctl) asrRun.current = null; }
    })();
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened editor
  }, [canWrite, project.id]);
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
  const waitWords = (autoClaude && retime !== "done") || langGate;

  // «Только титры»: once the file is here (and its sound is read), the words come by themselves and become the brand captions.
  // No AI montage: nothing else changes in the project. The address loses `captions` at once (a reload never repeats it).
  // «Только титры» without both languages in the link (post page, «Материалы», an old link): ONE gate card over the frame — the pair
  // (this project's language / the remembered pair) and one «Сделать титры» (09.12, P0-4). With both languages it starts at once.
  const [capOnly, setCapOnly] = useState<"" | "gate" | "running" | "done" | "silent" | "failed">(autoCaptions ? "running" : captionsOnly && !doc.words.length && canWrite ? "gate" : "");
  const capStarted = useRef(false);
  /**
   * «Сделать титры» / «Повторить» with the pair picked next to the button: recognition in «Язык видео», then — when «Язык титров» is
   * another — the translation (on the server in the same job; here only when the words came from this browser or the stored words).
   * One button, one progress, one result; a failed translation leaves the recognised captions and offers «Перевести ещё раз».
   */
  const startCaptionsOnly = useCallback(async (opts: { fresh?: boolean; auto?: boolean } = {}) => {
    const pair = langPairRef.current;
    setCapOnly("running"); setTranslateError(null);
    // pressing «Сделать титры» with the pair in view IS the person's choice of the speech language (F3): kept in the project
    setProj((d) => (d.speechLanguageConfirmed && d.speechLanguage === pair.speech ? d : { ...d, speechLanguage: pair.speech, speechLanguageConfirmed: true }));
    // the automatic start of a server-made project: the server's words only (reload / wait), never this browser
    const out = opts.auto && serverOnly.current && !opts.fresh ? await waitServerWords(pair.speech, { captions: pair.captions }) : await getWords(pair.speech, { fresh: opts.fresh, captions: pair.captions });
    let translated = true;
    if (out.kind === "words" && needsTranslation(pair) && !out.translation?.done) {
      if (out.translation?.error) { setTranslateError({ to: pair.captions, message: out.translation.error }); translated = false; }
      else translated = await translateRef.current(pair.captions, out.built);
    }
    // the server still works on it (this page stopped waiting): «Повторить» follows the same job (one job per project on the server)
    setCapOnly(out.kind === "words" ? "done" : out.kind === "silent" ? "silent" : out.kind === "failed" || out.kind === "running" ? "failed" : "");
    if (out.kind === "words") { setTab("captions"); if (translated) say(tl("montage.capOnly.ready"), "ok"); }
  }, [getWords, waitServerWords, say]);
  /** The translation pass alone (the words are already captions): «Перевести ещё раз», or after words from this browser. Saved as a version. */
  const translateRef = useRef<(to: CapLangCode, base?: MontageDoc) => Promise<boolean>>(async () => false);
  useEffect(() => {
    if (!autoCaptions || capStarted.current || !canWrite || fileState !== "ready" || !file || audioState === "working") return;
    capStarted.current = true;
    try { const u = new URL(window.location.href); u.searchParams.delete(CAPTIONS_ONLY_PARAM); u.searchParams.delete(CAPTION_LANG_PARAM); u.searchParams.delete(SPEECH_LANG_PARAM); window.history.replaceState(window.history.state, "", u.toString()); } catch { /* old browser: harmless */ }
    void startCaptionsOnly({ auto: true });
  }, [autoCaptions, canWrite, fileState, file, audioState, startCaptionsOnly]);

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
    if (v.paused) { v.playbackRate = 1; if (v.currentTime >= projRef.current.duration - 0.05) v.currentTime = 0; void v.play().catch(() => say("Браузер не дал запустить воспроизведение.", "bad")); } else v.pause();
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
      // b-roll inserts of the build stay; a «не резать» project never gets the plan's cuts (docWithPlan)
      return docWithPlan(d, plan, { toProject, projectFromClaude, keepFonts });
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
      // taken in another window / claim failed: the dialog closes (nothing runs here), the reason shows in «Автомонтаж»
      try { const ok = (await api<{ claimed: boolean }>(`/api/video/projects/${project.id}/auto-claim`, { method: "POST", body: { at } })).claimed; if (!ok) setAutoOpen(false); return ok ? "claimed" : "taken"; }
      catch { setAutoOpen(false); return "failed"; }
    },
    // SA onNeedWords: a montage (pressed or automatic) with no speech yet gets the words first — stored on the server, this browser,
    // or our server — then the plan call follows by itself; a video without speech is said plainly (never «нет расшифровки»)
    // F3 (integration 09.12): a pressed «Смонтировать» never recognises a guessed language either — with `speechLanguageConfirmed` not
    // true the same gate card as the automatic path shows, and the words come in the pair the person confirmed there
    // lead 09.12: a server-made project (or one with a server speech job) never recognises in this browser — the latest version is
    // reloaded and the server's words awaited («Жду распознавание на сервере…»)
    onNeedWords: async () => {
      const words = serverOnly.current ? waitServerWords : getWords;
      if (proj.speechLanguageConfirmed !== true) {
        const pair = await new Promise<LangPair>((done) => { manualGate.current = done; setLangGate(true); });
        return words(pair.speech, { captions: pair.captions });
      }
      return words(proj.speechLanguage === "lv" || proj.speechLanguage === "en" ? proj.speechLanguage : "ru");
    },
  });

  // ---- plaques on the preview: pick one by a click, drag it by hand (the move is stored as a frame fraction, the export draws the same)
  const [selAnim, setSelAnim] = useState<string | null>(null);
  const selAnimLive = selAnim && mp.anims?.some((a) => a.name === selAnim) ? selAnim : null;
  // what is picked on the timeline (a plaque picked there is also the plaque picked on the frame and in «Вставки»)
  const [tlSelRaw, setTlSel] = useState<TlRef | null>(null);
  const tlSel: TlRef | null = selAnimLive ? { kind: "anim", key: selAnimLive } : tlSelRaw?.kind === "anim" ? null : tlSelRaw;
  const tlSelRef = useRef(tlSel);
  tlSelRef.current = tlSel;
  /** a double click on a caption block of the timeline opens its text for editing (the counter focuses the field) */
  const [editCard, setEditCard] = useState(0);
  const pickTl = useCallback((r: TlRef | null) => {
    setTlSel(r);
    setSelAnim(r?.kind === "anim" ? r.key : null);
    const to = tabForSelection(r);
    if (to) setTab(to);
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
  /** `base`: the doc just built from fresh words (translated as it is — never a stale read of the history) */
  translateRef.current = async (to: CapLangCode, base?: MontageDoc) => {
    setTranslateError(null);
    setAsr({ busy: true, progress: null, error: "", phase: "translate", captions: to, since: Date.now() });
    try {
      const from = base ?? histRef.current.present;
      const tr = await fetchTranslation(project.id, from, to, project.business === "polar", tl("montage.captions.failed"));
      const cur = histRef.current.present;
      const next = applyTranslation(cur.cards.length === tr.cards && cur.words.length === from.words.length ? cur : from, tr);
      if (!next) throw new Error(tl("montage.captions.failed"));
      setHist((h) => commit(h, next));
      await save({ doc: next, note: `${tl("montage.captions.title")}: ${to.toUpperCase()}` });
      return true;
    } catch (e) {
      setTranslateError({ to, message: errorMessage(e) });
      return false;
    } finally { setAsr({ busy: false, progress: null, error: "" }); }
  };

  // «Язык титров» changed with captions on screen (the pair is the only language control; «Перевести готовые титры» is gone, 09.12)
  switchCaptionsRef.current = async (to: CapLangCode) => {
    const d = histRef.current.present;
    if (!canWrite || !d.cards.length || asrRun.current || to === shownLanguage(d as never)) return;
    // a wrong speech mark (the caption language taken for the speech) is corrected from the spoken words
    const speech = speechLanguageOf(d as never);
    const fix = (x: MontageDoc) => (speech && x.speechLanguage !== speech ? { ...x, speechLanguage: speech } : x);
    const stored = switchTrack(d as never, to) as MontageDoc | null;
    if (stored) {
      const next = fix(stored);
      setTranslateError(null);
      setHist((h) => commit(h, next));
      if ((await save({ doc: next, note: `${tl("montage.captions.title")}: ${to.toUpperCase()}` })) !== null) say(tl("montage.captions.switched"), "ok");
      return;
    }
    if (await translateRef.current(to, fix(d))) say(tl("montage.captions.translated"), "ok");
    else say(tl("montage.editor.wp2.langs.switchFailed", { lang: to.toUpperCase() }), "bad");
  };
  // the pair shows the language really on screen (a reverted version, the server's captions, a failed translation): honest switches
  useEffect(() => {
    if (asr.busy || capOnly === "running" || !proj.cards.length) return;
    const shown = shownLanguage(proj as never);
    if (shown && shown !== langPairRef.current.captions) { const p = { ...langPairRef.current, captions: shown }; setLangPairRaw(p); langPairRef.current = p; }
  }, [proj, asr.busy, capOnly]);

  // an automatic montage (`?auto=claude`) is stored as a version as soon as it is in the project: the owner opens a finished reel
  const [autoSave, setAutoSave] = useState(false);
  // SA auto-run: the montage is stored, then rendered in this tab (the dialog shows the reel when it is ready)
  // a project that already has its montage (an old `?auto=claude` link) opens the editor, not the dialog
  const [autoOpen, setAutoOpen] = useState(autoClaude && !doc.claude && canWrite && ai.planner && !langGate);
  /** «Смонтировать» on the language card (F3): the speech language is confirmed in the project, then the automatic montage starts */
  const confirmMontageLangs = () => {
    const p = langPairRef.current;
    setProj((d) => ({ ...d, speechLanguage: p.speech, speechLanguageConfirmed: true }));
    gateCaptions.current = p.captions !== p.speech ? p.captions : undefined;
    setLangGate(false);
    // the pressed montage waiting for the card: it goes on by itself (no automatic render dialog — the person is in the editor)
    const waiting = manualGate.current;
    if (waiting) { manualGate.current = null; waiting(p); return; }
    if (ai.planner) setAutoOpen(true);
  };
  const [autoRender, setAutoRender] = useState(false);
  const [exportSignal, setExportSignal] = useState(0);
  // the person's own «Экспорт» press: the post is asked about first (scheduled / approved), the automatic render never replaces a ready post
  const [askSignal, setAskSignal] = useState(0);
  const [cancelSignal, setCancelSignal] = useState(0);
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const startRender = useCallback(() => { setExportState((x) => (x ? { ...x, url: null, error: "" } : x)); setVisited((v) => (v.has("publish") ? v : new Set(v).add("publish"))); setAutoRender(true); setExportSignal((n) => n + 1); }, []);
  // «Скачать видео с титрами» (captions mode top bar): one click renders the reel here and the file downloads as soon as it is ready
  const [wantDownload, setWantDownload] = useState(false);
  const downloadCaptioned = useCallback(() => {
    if (exportState?.url && !exportState.running && !dirtyRef.current && exportState.version === savedRef.current.version) { saveBlobUrl(exportState.url, `${(title || "video").replace(/[^\p{L}\p{N}_-]+/gu, "-")}.mp4`); return; }
    setWantDownload(true); startRender();
  }, [exportState, title, startRender]);
  useEffect(() => {
    if (!wantDownload || !exportState || exportState.running) return;
    if (exportState.url) { setWantDownload(false); saveBlobUrl(exportState.url, `${(title || "video").replace(/[^\p{L}\p{N}_-]+/gu, "-")}.mp4`); }
    else if (exportState.error) setWantDownload(false);
  }, [wantDownload, exportState, title]);
  useEffect(() => {
    if (!autoSave) return;
    setAutoSave(false);
    const done = hist.present;
    void save({ doc: done, source: "ai_plan", note: tl("montage.ed.autoNote") }).then(async (v) => {
      if (v === null) return;
      // «Смонтировать с ИИ» on the start screen with «Язык титров» ≠ «Язык видео»: the montage's captions are translated before the render
      const to = pending?.captionLanguage ?? gateCaptions.current;
      if (to && done.words.length && to !== (done.captionLanguage ?? done.speechLanguage)) await translateRef.current(to, done);
      say(tl("montage.auto.saved"), "ok");
      if (autoOpen) startRender();
    });
  }, [autoSave, hist.present, save, say, autoOpen, startRender]);

  // autosave: 20 s after the last change (explicit «Сохранить версию» adds a note)
  useEffect(() => {
    if (!canWrite || !dirty) return;
    const id = setTimeout(() => { void save({ source: "edit", note: "Автосохранение" }); }, 20_000);
    return () => clearTimeout(id);
  }, [canWrite, dirty, hist.present, save]);
  // SA: closing the tab during the automatic montage or the render warns (the run lives in this tab)
  const autoRunning = autoOpen && !(exportState?.url && !exportState.running) && !claude.error && !claude.noSpeech;
  // the automatic render of a saved version resumes on the next open: closing the tab during it is not warned about
  const exportRunning = (!!exportState?.running && !exportState.auto) || (!!exportState?.uploading && !exportState.auto) || !!dropUp;
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty || autoRunning || exportRunning) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, autoRunning, exportRunning]);

  // ---- keyboard (SA: Space, ⌘/Ctrl+Z, ⌘/Ctrl+Shift+Z, Delete, ←/→ a frame, Shift a second; panel: J/K/L, Home/End, Esc — lib/video-editor/editor-ui.ts)
  const outDurRef = useRef(outDur);
  outDurRef.current = outDur;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const a = editorKey(e, keyTarget(e.target instanceof Element ? e.target : null));
      if (!a) return;
      const v = videoRef.current;
      switch (a.type) {
        case "toggle": e.preventDefault(); toggle(); break;
        case "pause": e.preventDefault(); v?.pause(); break;
        case "play":
          e.preventDefault();
          if (!v) break;
          if (!v.paused) v.playbackRate = v.playbackRate >= 2 ? 1 : 2;
          else toggle();
          break;
        case "back": e.preventDefault(); if (v) { v.pause(); seekSource(v.currentTime - a.sec); } break;
        case "step": e.preventDefault(); if (v) { v.pause(); seekSource(v.currentTime + a.sec); } break;
        case "home": e.preventDefault(); seekOutput(0); break;
        case "end": e.preventDefault(); seekOutput(outDurRef.current); break;
        case "undo": e.preventDefault(); setHist(histUndo); break;
        case "redo": e.preventDefault(); setHist(histRedo); break;
        case "remove": {
          // the item picked on the timeline or on the frame goes; a caption card is hidden (SA), its words stay in the text
          const sel = tlSelRef.current;
          if (!sel || !canWrite) break;
          e.preventDefault();
          if (sel.kind === "video") {
            // marked frames of the main clip are cut (own material is fitted to the new cuts as for any cut)
            const now = histRef.current.present;
            if (removeTimelineItem(now, sel) === now) { say(tl("montage.vrow.cantCut"), "info"); break; }
            setProj((p) => removeTimelineItem(p, sel));
            setTlSel(null);
            break;
          }
          setHist((h) => commit(h, removeTimelineItem(h.present, sel)));
          if (sel.kind !== "card") { setTlSel(null); setSelAnim(null); }
          break;
        }
        case "deselect": setTlSel(null); setSelAnim(null); setInlineEdit(null); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, canWrite, seekSource, seekOutput, setProj, say]);

  // ---- full-viewport edit mode (SA `.ed[data-mode=edit]`): the page under it does not scroll; «←» leads back to the list
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = document.documentElement, prev = el.style.overflow;
    el.style.overflow = "hidden";
    // the panel under the editor leaves the Tab order and screen readers (`inert` on every sibling up the tree); toasts stay live
    const made: HTMLElement[] = [];
    for (let node: HTMLElement | null = shellRef.current; node && node !== document.body; node = node.parentElement) {
      for (const sib of Array.from(node.parentElement?.children ?? [])) {
        if (sib === node || !(sib instanceof HTMLElement) || sib.inert || sib.matches("[aria-live],script,style")) continue;
        sib.inert = true; made.push(sib);
      }
    }
    return () => { el.style.overflow = prev; for (const x of made) x.inert = false; };
  }, []);
  // P2-19 phones: the preview is pinned (sticky top 0); the tabs pin right under it — its live height goes to `--ed-pin`
  const centerRef = useRef<HTMLElement>(null);
  // a text field in focus (phones: the keyboard is up) — the preview stops being pinned (editor-layout.css `data-typing`)
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const el = centerRef.current, host = shellRef.current?.querySelector<HTMLElement>(".ed");
    if (!el || !host || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => host.style.setProperty("--ed-pin", `${Math.round(el.getBoundingClientRect().height)}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const { ask, dialog: askDialog } = useConfirm();
  // P0-5: back to where the person came from (`?returnTo=`), else the post of this project, else the Library «Видео»
  const [back] = useState(() => editorBack(typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("returnTo"), project.postId));
  const leave = async (to = back.href) => {
    // a file is still uploading / being cut: leaving stops it (M3) — asked first; the part already in «Материалы» stays there
    if (dropUp && !(await ask({ title: tl("common.confirm.dropLeave.title"), text: tl("common.confirm.dropLeave.text", { name: dropUp.name }), ok: tl("common.confirm.dropLeave.ok"), no: tl("common.confirm.dropLeave.no") }))) return;
    setLeaving(true);
    // unsaved edits are stored as a version first (autosave would do it in 20 s; the way out must not lose them)
    if (canWrite && dirty) { const v = await save({ source: "edit", note: tl("montage.ed.savedOnLeave") }); if (v === null) { setLeaving(false); return; } }
    router.push(to);
  };

  const ed: Ed = {
    project, proj, mp, setProj, undo: () => setHist(histUndo), redo: () => setHist(histRedo), canUndo: canUndo(hist), canRedo: canRedo(hist),
    t, seekSource, seekOutput, playRange, canWrite, ai, brand, brandStyle, sourceUrl, file, sourceLoading: download && !download.error ? sourceLine : "", needFile, audio, analysis, audioState, asr, recognise, makeCaptions: () => void startCaptionsOnly(), capOnly, langPair, setLangPair, translateError, retryTranslate: () => { if (translateError) void translateRef.current(translateError.to); }, speechLog, speechHoles, buildSpeech: proj.buildSpeech, music, setMusic, musicLoading: musicState.loading, musicError: musicState.error, say,
    save, savedVersion: saved.version, dirty, saving, outDur, map, replaceDoc: (d: MontageDoc) => setHist((h) => commit(h, d)),
    selAnim: selAnimLive, setSelAnim, plaquesShown, captionBand: bandFrac,
    projectId: project.id, claudeLayer: claude.active ? claude.prepareExport : undefined, layerReady: !claude.active || claude.ready, holdExport: !!claude.phase || claude.autoWaiting || capOnly === "running" || langGate || (autoOpen && !autoRender), reportExport: claude.reportExport,
  };

  const outT = map ? (sourceToOutput(map, Math.min(t, mp.duration - 1e-6)) ?? 0) : t;
  const dips = useMemo(() => dipOutputSpans(proj), [proj]);
  const muted = useMemo(() => mutedOutputSpans(proj), [proj]);
  useMusicPreview({ music, settings: proj.music, map, duration: mp.duration, speech: analysis?.spans, dips, mute: muted, playing, outT });
  const aspect = `${size.w} / ${size.h}`;

  // ---- side column: tabs stay mounted once opened (an export or a scan keeps running when the person looks at another tab)
  const openTab = useCallback((x: Tab) => { setTab(x); setVisited((v) => (v.has(x) ? v : new Set(v).add(x))); setTlSel(null); }, []);
  useEffect(() => { setVisited((v) => (v.has(tab) ? v : new Set(v).add(tab))); }, [tab]);
  // a timeline pick that has its own inspector (caption, b-roll, zoom, pause, music dip) shows it over the tabs (SA `timelineOnly`)
  const paneSel = tlSel && !tabForSelection(tlSel) ? tlSel : null;
  const [gfxOpen, setGfxOpen] = useState(false);
  const [picker, setPicker] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  // «Сделать титры заново» runs at once, no confirm (owner 08.12): ↶ brings the previous words and captions back
  // «Повторить» runs with the pair shown next to it now (a changed «Язык видео» / «Язык титров» re-runs with the new pair)
  const redoCaptions = () => { pickTl(null); setProj((p) => ({ ...p, words: [], cards: [], captionOmittedWordIds: [] })); say(tl("montage.list.redoStarted"), "info"); void startCaptionsOnly({ fresh: true }); };
  // A file dropped on the editor (P1-6, 09.12): without the source it becomes the source; with the source here a video or a photo becomes
  // own b-roll of THIS project at the playhead (it is saved to «Материалы» of the business first, so the export and other devices find it).
  // A drop never opens another project and never replaces the footage; a new project is only «Начать заново» in ⋯.
  const [dropOver, setDropOver] = useState(false);
  // H1 (09.12): the uploaded file passes the picker's gate on the server (same business; rights, hold, health data, minors) before it goes
  // in — people in the frame are no question here (owner 10.12). M2: a video opens the piece picker (BrollFrom) to choose the moment.
  const [pickerStart, setPickerStart] = useState<PoolCard | null>(null);
  const placeOwn = (o: { materialId: string; assetId: string; kind: "photo" | "video"; name: string }) => {
    if (o.kind === "photo") {
      const r = rangeAt(videoRef.current?.currentTime ?? t, doc.duration, 3);
      const ins: MontageInsert = { id: newInsertId(), assetId: o.assetId, kind: "photo", name: o.name, start: r.start, end: r.end, fade: true };
      setProj((p) => ({ ...p, inserts: [...(p.inserts ?? []), ins] }));
      pickTl({ kind: "insert", key: ins.id }); seekSource(ins.start + 0.1);
      say(tl("montage.editor.wp2.drop.added", { name: o.name }), "ok");
      return;
    }
    setPickerStart({ id: o.materialId, kind: "video", business: project.business, title: o.name, assetId: o.assetId, thumb: null, consent: { organic: "ok" } });
    setPicker(true);
    say(tl("montage.editor.wp2.drop.pickPiece", { name: o.name }), "info");
  };
  const checkOwn = async (o: { materialId: string; assetId: string; kind: "photo" | "video"; name: string }) => {
    const c = await api<{ ok: boolean; code?: string; text?: string }>(`/api/video/projects/${project.id}/broll?asset=${o.assetId}`);
    if (c.ok) { placeOwn(o); return; }
    // another brand's file (a duplicate the upload found there) is never inserted; anything else: the file stays in «Материалы»
    say(c.code === "other_business" ? (c.text ?? "") : tl("montage.editor.wp2.drop.blocked", { why: c.text ?? "" }), "bad");
  };
  const addOwnMaterial = async (f: File) => {
    if (!canWrite) { say(tl("montage.editor.wp2.drop.readOnly"), "bad"); return; }
    if (dropUp) { say(tl("montage.editor.wp2.drop.busy"), "info"); return; }
    const name = (f.name.replace(/\.[^.]+$/u, "") || tl("montage.ins.video")).slice(0, 200);
    setDropUp({ name, pct: 0, phase: "upload" });
    let stored = false;
    try {
      const { uploadFile } = await import("@/components/marketing/pool-uploader");
      const u = await uploadFile(f, project.business, (pct) => setDropUp((x) => (x ? { ...x, pct } : x)));
      if (!u.assetId || (u.kind !== "photo" && u.kind !== "video")) throw new Error(tl("montage.editor.wp2.drop.notMedia"));
      stored = true;
      setDropUp((x) => (x ? { ...x, phase: "clip" } : x));
      await checkOwn({ materialId: u.materialId, assetId: u.assetId, kind: u.kind, name });
    } catch (e) {
      say(stored ? tl("montage.editor.wp2.drop.failedKept", { why: errorMessage(e) }) : tl("montage.editor.wp2.drop.failed", { why: errorMessage(e) }), "bad");
    } finally { setDropUp(null); }
  };
  const onEditorDrop = async (e: ReactDragEvent) => {
    const files = Array.from(e.dataTransfer.files);
    const video = files.find((x) => x.type.startsWith("video/") || ACCEPTED_VIDEO_EXT.test(x.name));
    const media = video ?? files.find((x) => x.type.startsWith("image/"));
    setDropOver(false);
    if (!media) return;
    e.preventDefault();
    if (fileState !== "ready" && canWrite) { if (video) void attach(video, true); else say(tl("montage.editor.wp2.drop.needSource"), "info"); return; }
    void addOwnMaterial(media);
  };
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const away = (e: PointerEvent) => { if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMoreOpen(false); };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [moreOpen]);
  const reattachRef = useRef<HTMLInputElement>(null);
  const counts: Partial<Record<Tab, number>> = { captions: mp.cards.filter((c) => !c.hidden).length, plaques: mp.overlays.length + (mp.anims?.length ?? 0) };
  const saveState = saving ? tl("montage.ed.saving") : dirty ? tl("montage.ed.unsaved") : tl("montage.ed.saved", { v: saved.version });

  return (
    <div className="ed-shell" data-testid="video-editor" ref={shellRef} data-drop={dropOver ? "over" : undefined}
      onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes("Files")) { e.preventDefault(); setDropOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOver(false); }}
      onDrop={(e) => void onEditorDrop(e)}>
      {askDialog}
      {dropOver && <div className="ed-drop" data-testid="ed-drop" aria-hidden="true">{fileState === "ready" ? tl("montage.editor.wp2.drop.over") : tl("montage.ed.dropAttach")}</div>}
      <div className="ed" data-mode="edit" data-layout="sa-edit" data-capbar={capOnly || wantDownload || langGate ? "" : undefined} data-typing={typing ? "" : undefined}
        onFocusCapture={(e) => setTyping(isTextField(e.target) && !(e.target as Element).closest(".ed-top"))} onBlurCapture={() => setTyping(false)}>
        <header className="ed-top" data-testid="ed-top">
          <button type="button" className="btn-ghost ed-back" onClick={() => void leave()} disabled={leaving} aria-label={back.label} title={back.label} data-testid="ed-back"><Icon name="back" className="h-5 w-5" /><span className="ed-back-label">{back.label}</span></button>
          <span className={clsx("chip", project.business === "polar" ? "bg-polar-soft text-polar" : "bg-home-soft text-home")}>{project.businessShort ?? project.businessName}</span>
          <div className="ed-file">
            {canWrite ? (
              <input className="ed-title" aria-label={tl("montage.ed.titleAria")} value={title} maxLength={120}
                onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                onBlur={() => { if (title.trim() && title !== project.title) void api(`/api/video/projects/${project.id}`, { method: "PATCH", body: { title } }).catch((e) => say(errorMessage(e), "bad")); }} />
            ) : <span className="ed-title">{title}</span>}
            <span className="ed-status" role="status" data-testid="save-state" aria-live="polite">{!canWrite ? (project.archived ? tl("montage.ed.archived") : tl("montage.ed.readOnly")) : saveState}{project.sourceName ? ` · ${project.sourceName}` : ""}</span>
          </div>
          <span className="ed-sp" />
          <div className="ed-hist">
            <button type="button" className="btn-quiet ed-icon" onClick={ed.undo} disabled={!ed.canUndo} aria-label={tl("montage.ed.undo")} title={tl("montage.ed.undoTip")} data-testid="ed-undo">↶</button>
            <button type="button" className="btn-quiet ed-icon" onClick={ed.redo} disabled={!ed.canRedo} aria-label={tl("montage.ed.redo")} title={tl("montage.ed.redoTip")} data-testid="ed-redo">↷</button>
          </div>
          {canWrite && <button type="button" className="btn-ghost" disabled={!dirty || saving} onClick={() => void save({ note: tl("montage.ed.savedByHand") })} data-testid="ed-save">{tl("montage.ed.saveVersion")}</button>}
          <div className="ed-more" ref={moreRef}>
            <button type="button" className="btn-quiet ed-icon" aria-haspopup="menu" aria-expanded={moreOpen} aria-label={tl("montage.ed.more")} title={tl("montage.ed.more")} data-testid="more-menu" onClick={() => setMoreOpen((v) => !v)}><Icon name="more" className="h-5 w-5" /></button>
            {moreOpen && (
              <div className="ed-pop" role="menu" aria-label={tl("montage.ed.more")}>
                <button type="button" role="menuitem" autoFocus onClick={() => { setMoreOpen(false); openTab("versions"); }}>{tl("montage.ed.versions")}</button>
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setKeysOpen(true); }} data-testid="keys-open">{tl("montage.ed.keys")}</button>
                {canWrite && <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); reattachRef.current?.click(); }}>{tl("montage.ed.otherFile")}</button>}
                {canWrite && <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void leave("/content/video#montage-start"); }} title={tl("montage.ed.startOverTip")} data-testid="start-over">{tl("montage.ed.startOver")}</button>}
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void leave(); }}>← {back.label}</button>
              </div>
            )}
            <input ref={reattachRef} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void attach(f, true); }} />
          </div>
          <button type="button" className="btn-primary" disabled={fileState !== "ready"} onClick={() => { openTab("publish"); setAskSignal((n) => n + 1); }} data-testid="ed-export"><Icon name="send" className="mr-1 inline h-4 w-4" />{tl("montage.ed.export")}</button>
        </header>

        {(capOnly || wantDownload || langGate) && <CaptionsBar state={langGate ? "gate" : capOnly} asr={asr} translateFailed={!!translateError} duration={mp.duration} cards={mp.cards.filter((c) => !c.hidden).length} exportState={exportState} want={wantDownload}
          ready={fileState === "ready"} source={download ? sourceLine : ""} onDownload={downloadCaptioned} onOpen={() => openTab("captions")}
          gate={{ pair: langPair, setPair: setLangPair, make: langGate ? confirmMontageLangs : () => void startCaptionsOnly(), fileLoading: fileState === "loading", montage: langGate }} />}
        {msg && <div className="ed-msg" data-tone={msg.tone} role={msg.tone === "bad" ? "alert" : "status"}>
          <span className="flex-1">{msg.text}</span><button type="button" className="btn-quiet !px-1.5 !py-0" aria-label={tl("montage.ed.close")} onClick={() => setMsg(null)}><Icon name="x" className="h-4 w-4" /></button>
        </div>}

        <section className="ed-center" data-testid="ed-center" ref={centerRef}>
          <div className="ed-frame" style={{ aspectRatio: aspect }} data-testid="ed-frame">
            {fileState === "ready" ? (
              <>
                <video ref={videoRef} src={url ?? undefined} className="hidden" playsInline preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} data-testid="video-el"
                  onError={() => {
                    // the stream from the server broke (network): the downloaded file takes over as soon as it is here
                    if (streamUrl) { streamBroken.current = true; if (fileRef.current) { setStreamUrl(null); return; } if (download) return; }
                    say(tl("montage.ed.cantPlay"), "bad");
                  }} />
                <canvas ref={canvasRef} width={size.w} height={size.h} data-testid="video-canvas" role="img" aria-label={tl("montage.ed.canvasAria")}
                  style={plaquesShown ? { touchAction: "none" } : undefined} onPointerDown={onCanvasDown} onPointerMove={onCanvasMove} onPointerUp={onCanvasUp} onPointerCancel={onCanvasUp} onDoubleClick={onCanvasDouble} />
                {/* Claude animations: the sandbox exactly over the frame (same format) */}
                <div className="pointer-events-none absolute inset-0">{claude.overlay}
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
                </div>
              </>
            ) : (
              <div className="ed-nofile" data-testid="ed-nofile" data-screen={screen}>
                {screen === "finding" ? <p className="text-sm" role="status">{tl("montage.ed.findingFile")}</p>
                  // a server project: the server copy opens (never the local lookup text, never the file picker — owner 12.12)
                  : screen === "opening" ? <p className="text-sm" role="status" data-testid="source-opening">{sourceLine || tl("montage.ed.sourceOpening")}</p>
                  : screen === "gone" ? <><Icon name="reel" className="h-8 w-8 opacity-70" /><p className="max-w-[300px] text-sm" role="alert" data-testid="source-gone">{sourceError || tl("montage.ed.sourceGone")}</p></>
                  : screen === "failed" ? <><Icon name="reel" className="h-8 w-8 opacity-70" /><p className="max-w-[300px] text-sm" role="alert">{sourceError || tl("montage.ed.sourceFailed", { status: "?" })}</p>
                    <button type="button" className="btn-primary min-h-[44px]" onClick={() => { setFileState("loading"); setDownload(null); setLoadKey((k) => k + 1); }} data-testid="source-retry">{tl("montage.ed.sourceRetry")}</button></>
                  : (
                  <>
                    <Icon name="reel" className="h-8 w-8 opacity-70" />
                    <p className="max-w-[260px] text-sm">{screen === "mismatch" ? tl("montage.ed.wrongFile") : tl("montage.ed.noFile")} {project.sourceName && tl("montage.ed.pickSame", { name: project.sourceName })}</p>
                    <label className="btn-primary min-h-[44px] cursor-pointer">{tl("montage.ed.attach")}
                      <input type="file" accept="video/*" hidden data-testid="reattach-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void attach(f, true); }} />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="ed-transport">
            <button type="button" className="btn-primary ed-play" onClick={toggle} disabled={fileState !== "ready"} aria-label={playing ? tl("montage.ed.pause") : tl("montage.ed.play")} aria-keyshortcuts="Space" data-testid="play-btn">{playing ? "❚❚" : "▶"}</button>
            <span className="ed-tc" data-testid="clock">{clock(outT)} <i>/ {clock(outDur)}</i></span>
            <input type="range" className="ed-scrub" min={0} max={Math.max(0.1, outDur)} step={0.05} value={Math.min(outT, outDur)} disabled={fileState !== "ready"}
              onChange={(e) => seekOutput(Number(e.target.value))} aria-label={tl("montage.ed.position")} />
            <button type="button" className="btn-ghost" aria-pressed={tab === "text" && !paneSel} onClick={() => openTab("text")} data-testid="ed-transcript">{tl("montage.ed.transcript")}</button>
          </div>
          {(audioState !== "idle" || asr.busy || asr.error || dropUp || (download && fileState === "ready")) && <div className="ed-notes">
            {download && fileState === "ready" && <p role={download.error ? "alert" : "status"} className={download.error ? "bad" : undefined} data-testid="source-download">{sourceLine}
              {download.error && <> <button type="button" className="btn-quiet !min-h-[28px] !px-2" onClick={() => { setDownload(null); setLoadKey((k) => k + 1); }} data-testid="source-download-retry">{tl("montage.ed.sourceRetry")}</button></>}</p>}
            {dropUp && <p role="status" data-testid="drop-progress">{dropUp.phase === "upload" ? tl("montage.editor.wp2.drop.uploading", { name: dropUp.name, pct: dropUp.pct }) : tl("montage.editor.wp2.drop.checking", { name: dropUp.name })}</p>}
            {audioState === "working" && <p>{tl("montage.ed.audioWorking")}</p>}{asr.busy && <p data-testid="asr-progress">{asrLabel(asr, mp.duration)}</p>}{asr.error && <p className="bad">{asr.error}</p>}{audioState === "none" && <p>{tl("montage.ed.noAudio")}</p>}
          </div>}
        </section>

        <div className="ed-side">
          <aside className="ed-left" data-testid="ed-side">
            <nav className="ed-tabs" role="tablist" aria-label={tl("montage.ed.sections")}>
              {TABS.map((x) => (
                <button key={x.id} type="button" role="tab" aria-selected={!paneSel && tab === x.id} data-testid={`tab-${x.id}`} title={x.full()} onClick={() => openTab(x.id)}>
                  {x.label()}{counts[x.id] ? <em>{counts[x.id]}</em> : null}
                </button>
              ))}
            </nav>
            {paneSel && <div className="ed-pane" data-testid="ed-selection"><SelectionInspector ed={ed} selected={paneSel} onClose={() => pickTl(null)} /></div>}
            {/* «Экспорт» is always mounted: every saved version renders its MP4 by itself in the background (owner 12.12) */}
            {TABS.filter((x) => visited.has(x.id) || x.id === "publish").map((x) => (
              <div key={x.id} className="ed-pane space-y-3" role="tabpanel" hidden={!!paneSel || tab !== x.id} data-testid={`pane-${x.id}`}>
                {x.id === "text" && <TranscriptPanel ed={ed} />}
                {x.id === "ai" && <>{claude.panel}<BrandSuggestCard ed={ed} /><details className="card p-0"><summary className="cursor-pointer p-4 text-sm font-semibold">{tl("montage.ed.quickAuto")}</summary><div className="p-3 pt-0"><EdlPanel ed={ed} /></div></details></>}
                {x.id === "captions" && <><CaptionsOnlyStatus ed={ed} onText={() => openTab("text")} /><CaptionList ed={ed} editSignal={editCard} selected={tlSel?.kind === "card" ? tlSel.key : null} onSelect={(id) => pickTl(id ? { kind: "card", key: id } : null)}
                  onRedo={redoCaptions} onMake={() => void startCaptionsOnly()} onAuto={() => openTab("ai")} /><CaptionsPanel ed={ed} /></>}
                {x.id === "plaques" && <PlaquesPanel ed={ed} />}
                {x.id === "audio" && <AudioPanel ed={ed} removeMusic={async () => { await deleteFile(musicKey(project.id)); setMusic(null); }} />}
                {x.id === "versions" && <VersionsPanel ed={ed} onReverted={async (v: number) => {
                  try { const r = await api<{ doc: MontageDoc }>(`/api/video/projects/${project.id}/versions/${v}`); setHist(historyOf(r.doc)); setSaved({ doc: r.doc, version: v }); savedRef.current = { doc: r.doc, version: v }; } catch (e) { say(errorMessage(e), "bad"); }
                }} />}
                {x.id === "publish" && <PublishPanel ed={ed} runSignal={exportSignal} askSignal={askSignal} cancelSignal={cancelSignal} onState={setExportState} />}
              </div>
            ))}
          </aside>
        </div>

        <footer className="ed-bottom" data-testid="ed-bottom">
          <Timeline doc={proj} mp={mp} map={map} t={t} selected={tlSel} canWrite={canWrite}
            onSelect={pickTl} onSeekOutput={seekOutput}
            onLive={(d) => setHist((h) => setLive(h, d))}
            // a drag that changed the cuts (a video piece trimmed) fits own material to them, in the same undo step
            onCommit={(before) => setHist((h) => commitSince(h.present.cuts !== before.cuts && h.present.inserts?.length ? setLive(h, { ...h.present, inserts: fitInsertsToCuts(h.present.inserts, h.present.cuts) }) : h, before))}
            onChange={(d) => setHist((h) => commit(h, d))}
            videoUrl={url} audio={audio} onEditCard={(r) => { pickTl(r); setEditCard((n) => n + 1); }}
            onAddGraphic={() => setGfxOpen(true)} onAddInsert={() => setPicker(true)}
            onRemovePunch={(r) => { setProj((p) => removeTimelineItem(p, r)); if (tlSel?.kind === "zoom") pickTl(null); }}
            tools={<TimelineToolbar ed={ed} setSelected={pickTl} onGraphicAdded={() => openTab("plaques")} gfxOpen={gfxOpen} setGfxOpen={setGfxOpen} onAddInsert={() => setPicker(true)} />} />
        </footer>

        {picker && <InsertPicker ed={ed} initial={pickerStart} uploaded={!!pickerStart} onClose={() => { setPicker(false); setPickerStart(null); }} onUpload={(f) => { setPicker(false); setPickerStart(null); void addOwnMaterial(f); }} onPick={(x) => { setPicker(false); setPickerStart(null); setProj((p) => ({ ...p, inserts: [...(p.inserts ?? []), x] })); pickTl({ kind: "insert", key: x.id }); seekSource(x.start + 0.1); say(tl("montage.ins.added", { name: x.name }), "ok"); }} />}
        {keysOpen && <KeysHelp onClose={() => setKeysOpen(false)} />}
        {autoOpen && (() => {
          const montage: AutoPhase = claude.phase ? "running" : proj.claude ? "done" : claude.error ? "failed" : claude.autoWaiting && !waitWords && !asr.busy ? "running" : "wait";
          const render: AutoPhase = !autoRender ? "wait" : exportState?.running ? "running" : exportState?.url ? "done" : exportState?.error ? "failed" : "running";
          const detail = montage === "running" ? `${claude.busyText}${claude.elapsed > 0 ? ` ${claude.elapsed} ${tl("montage.tl.sec")}` : ""}`
            : render === "running" ? tl("montage.autoRun.renderDetail", { pct: Math.round((exportState?.progress ?? 0) * 100) }) : asr.busy ? asrLabel(asr, mp.duration) : waitWords ? tl("montage.auto.waiting") : "";
          return <AutoRunDialog title={title} words={mp.words.length} asrBusy={asr.busy} waitWords={waitWords} montage={montage} render={render} detail={detail} genre={initialGenre} error={claude.error || exportState?.error || ""}
            noSpeech={claude.noSpeech} onNoSpeechRun={() => claude.runWithoutSpeech()}
            result={exportState?.url ? { url: exportState.url, seconds: exportState.seconds, bytes: exportState.bytes, saved: exportState.saved, uploading: exportState.uploading } : null}
            scores={claude.scoresView} suggest={<BrandSuggestCard ed={ed} />}
            onHide={() => setAutoOpen(false)}
            onStop={() => {
              // SA stopAuto: recognition, the AI run and the render stop; an AI answer that still arrives is dropped (nothing written, no version)
              claude.stop(); asrRun.current?.abort(); setCancelSignal((n) => n + 1); setAutoRender(false); setAutoOpen(false);
              say(montage === "running" ? tl("montage.autoRun.stoppedAi") : tl("montage.autoRun.stopped"), "info");
            }}
            onOpenPublish={() => { setAutoOpen(false); openTab("publish"); }}
            onRetry={() => { if (montage === "failed") { setAutoOpen(false); openTab("ai"); } else startRender(); }}
            onRedo={(wish) => { setAutoRender(false); void claude.revise(wish).then((ok) => { if (ok) startRender(); }); }} />;
        })()}
      </div>
    </div>
  );
}

/** A field the person types into (the on-screen keyboard comes up on a phone). */
function isTextField(el: EventTarget | null): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && ["text", "search", "number", ""].includes(el.type);
}

/** «Горячие клавиши» from the ⋯ menu: the shortcuts of this screen. */
const KEYS: Array<[string, () => string]> = [
  ["Space", () => tl("montage.keys.toggle")], ["J / K / L", () => tl("montage.keys.jkl")], ["← →", () => tl("montage.keys.frame")], ["Shift + ← →", () => tl("montage.keys.second")],
  ["Home / End", () => tl("montage.keys.ends")], ["Delete", () => tl("montage.keys.remove")], ["Esc", () => tl("montage.keys.deselect")], ["Ctrl/⌘ + Z", () => tl("montage.keys.undo")],
  ["Ctrl/⌘ + Shift + Z", () => tl("montage.keys.redo")], ["Tab → ← →", () => tl("montage.keys.itemMove")], ["Alt + ← →", () => tl("montage.keys.itemEnd")], ["Alt + Shift + ← →", () => tl("montage.keys.itemStart")],
];
function KeysHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }; addEventListener("keydown", esc, true); return () => removeEventListener("keydown", esc, true); }, [onClose]);
  return (
    <div className="ed-modal" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card p-4" role="dialog" aria-modal="true" aria-label={tl("montage.ed.keys")} data-testid="keys-help" style={{ width: "min(480px, 100%)" }}>
        <div className="mb-2 flex items-center gap-2"><h3 className="h2 flex-1">{tl("montage.ed.keys")}</h3><button type="button" className="btn-quiet !px-1.5" aria-label={tl("montage.ed.close")} onClick={onClose} autoFocus><Icon name="x" className="h-4 w-4" /></button></div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">{KEYS.map(([k, d]) => <Fragment key={k}><dt><kbd className="chip border border-line font-mono">{k}</kbd></dt><dd>{d()}</dd></Fragment>)}</dl>
      </div>
    </div>
  );
}

export type AsrState = {
  busy: boolean; progress: AsrProgress | null; error: string; step?: "stored" | "device" | "server"; since?: number;
  /** the language recognised / the captions language when a translation follows; `phase: "translate"` = translating the captions now,
   *  `"align"` = the server puts the recognised text on the sound's times */
  speech?: CapLangCode; captions?: CapLangCode; phase?: "align" | "fix" | "translate";
  /** the words come from our server only (a server-made project): «Жду распознавание на сервере…» */
  wait?: boolean;
  /** the whole video is still downloading from the server (owner 12.12): «Жду видео с сервера…» */
  source?: boolean;
};

const RECOGNISE: Record<CapLangCode, (pct: number) => string> = {
  ru: (pct) => tl("montage.langs.recogniseRu", { pct }), lv: (pct) => tl("montage.langs.recogniseLv", { pct }), en: (pct) => tl("montage.langs.recogniseEn", { pct }),
};
const TRANSLATE: Record<CapLangCode, () => string> = { ru: () => tl("montage.langs.translateRu"), lv: () => tl("montage.langs.translateLv"), en: () => tl("montage.langs.translateEn") };

/**
 * «Распознаю русскую речь… N%» → «Выравниваю тайминги…» → «Перевожу титры на латышский…» (one percent across the model download, its loading and the recognition;
 * the server's run by its time). Without a known language: «Распознаю речь… N%».
 */
export function asrLabel(a: Pick<AsrState, "progress" | "step" | "since" | "speech" | "captions" | "phase" | "wait" | "source">, durationSec: number): string {
  if (a.source) return tl("montage.ed.waitSource");
  if (a.phase === "translate" && a.captions) return TRANSLATE[a.captions]();
  if (a.phase === "align") return tl("montage.speech.align");
  if (a.phase === "fix") return tl("montage.speech.fix");
  // the server's own progress when it reports one; never a time estimate that stops at 93 % (lead 09.12)
  if (a.wait) return typeof a.progress?.progress === "number" && a.progress.progress > 0 ? tl("montage.speech.serverWaitPct", { pct: Math.min(99, Math.round(a.progress.progress * 100)) }) : tl("montage.speech.serverWait");
  if (a.step === "stored") return tl("montage.speech.stored");
  const pct = speechPercent({ step: a.step, phase: a.progress?.phase, progress: a.progress?.progress, elapsedSec: a.since ? (Date.now() - a.since) / 1000 : 0, durationSec });
  if (a.speech && (a.step === "server" || a.progress?.phase === "transcribe")) return RECOGNISE[a.speech](pct);
  if (a.step === "server") return tl("montage.speech.server", { pct });
  if (a.progress?.phase === "download") return tl("montage.ed.asrDownload", { pct });
  if (a.progress?.phase === "model-load") return tl("montage.ed.asrLoad", { pct });
  if (!a.step && !a.progress) return tl("montage.ed.asrRunning");
  return tl("montage.speech.running", { pct });
}

/** «Только титры» and «Сделать титры»: what is happening with the words, and the next step when they did not come. */
function CaptionsOnlyStatus({ ed, onText }: { ed: Ed; onText: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => { if (!ed.asr.busy) return; const id = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(id); }, [ed.asr.busy]);
  if (ed.asr.busy) return <p className="card p-3 text-sm font-semibold" role="status" data-testid="captions-only-status" data-state="running">{asrLabel(ed.asr, ed.mp.duration)}</p>;
  // P2-10: plain lines for a person (how much speech, who recognised it, what was not heard); the raw journal never reaches the screen
  const human = speechLogSummary(ed.speechLog);
  const details = human.length > 0 && (
    <details className="text-xs text-muted" data-testid="speech-log"><summary className="cursor-pointer font-semibold">{tl("montage.editor.wp2.log.title")}</summary>
      <ul className="mt-1 space-y-0.5 pl-1">{human.map((l) => <li key={l}>{l}</li>)}</ul></details>
  );
  // the captions are recognised, their translation failed: they stay on screen; the translation alone can be repeated
  if (ed.translateError && ed.mp.words.length) return (
    <div className="card space-y-2 p-3 text-sm" role="alert" data-testid="captions-only-status" data-state="translate-failed">
      <p className="font-semibold">{tl("montage.langs.translateFailed", { why: ed.translateError.message })}</p>
      {ed.canWrite && <button type="button" className="btn-primary" onClick={ed.retryTranslate} data-testid="captions-translate-retry">{tl("montage.langs.translateRetry")}</button>}
      {details}
    </div>
  );
  if (ed.speechHoles.length && ed.mp.words.length) return (
    <div className="card space-y-2 p-3 text-sm" role="alert" data-testid="captions-only-status" data-state="holes">
      <p className="font-semibold">{tl("montage.speech.holes", { spans: spansClock(ed.speechHoles) })}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={onText} data-testid="captions-holes-text">{tl("montage.capOnly.pasteText")}</button>
        {ed.canWrite && <button type="button" className="btn-ghost" onClick={ed.makeCaptions} data-testid="captions-holes-retry">{tl("montage.capOnly.retry")}</button>}
      </div>
      {details}
    </div>
  );
  if (ed.capOnly === "done" && ed.mp.cards.length) return <div className="card space-y-1 bg-ok/10 p-3 text-sm" role="status" data-testid="captions-only-status" data-state="done"><p className="font-semibold">{tl("montage.capOnly.ready")}</p>{details}</div>;
  // the server build found no words (owner 10.12: never a silent «готово» with zero captions): what happened and what to press
  if (!ed.capOnly && !ed.mp.words.length && (ed.buildSpeech === "no_speech" || ed.buildSpeech === "failed")) return (
    <div className="card space-y-2 p-3 text-sm" role="alert" data-testid="captions-build-speech" data-state={ed.buildSpeech}>
      <p>{ed.buildSpeech === "no_speech" ? tl("montage.build.noSpeech") : tl("montage.build.speechFailed")}</p>
      <div className="flex flex-wrap gap-2">
        {ed.canWrite && <button type="button" className="btn-primary" onClick={ed.makeCaptions} data-testid="captions-build-retry">{tl("montage.capOnly.retry")}</button>}
        <button type="button" className="btn-ghost" onClick={onText} data-testid="captions-build-text">{tl("montage.capOnly.pasteText")}</button>
      </div>
    </div>
  );
  if ((ed.capOnly === "silent" || ed.capOnly === "failed") && !ed.mp.words.length) return (
    <div className="card space-y-2 p-3 text-sm" role="alert" data-testid="captions-only-status" data-state={ed.capOnly}>
      <p>{ed.capOnly === "silent" ? tl("montage.speech.silentCaptions") : ed.asr.error}</p>
      {details}
      <div className="flex flex-wrap gap-2">
        {ed.capOnly === "failed" && <button type="button" className="btn-primary" onClick={ed.makeCaptions} data-testid="captions-only-retry">{tl("montage.capOnly.retry")}</button>}
        <button type="button" className="btn-ghost" onClick={onText} data-testid="captions-only-text">{tl("montage.capOnly.pasteText")}</button>
      </div>
    </div>
  );
  return null;
}

/** Saves a finished file (blob URL) to the person's downloads. */
function saveBlobUrl(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
}

/**
 * Captions mode (`?captions=1`, owner 08.12 «закинуть файл и нажать кнопку про титры»): one clear bar under the top bar —
 * «Делаю титры… N%» → «Титры готовы» + a big «Скачать видео с титрами» (one click: the reel renders here and downloads when ready).
 */
export function CaptionsBar({ state, asr, duration, cards, exportState, want, ready, source, onDownload, onOpen, translateFailed, gate }: {
  state: "" | "gate" | "running" | "done" | "silent" | "failed"; asr: Pick<AsrState, "busy" | "progress" | "step" | "since" | "error" | "speech" | "captions" | "phase" | "wait" | "source">; duration: number; cards: number;
  exportState: ExportState | null; want: boolean; ready: boolean; onDownload: () => void; onOpen: () => void;
  /** the server copy still downloading: its line («Загружаю видео с сервера · 45 %») instead of «читаю видео» */
  source?: string;
  /** the captions are recognised but not translated into «Язык титров»: never «Титры готовы» — the failure and where to retry */
  translateFailed?: boolean;
  /** «Только титры» opened without the two languages: the pair and one button, before anything runs */
  gate?: { pair: LangPair; setPair: (p: LangPair) => void; make: () => void; fileLoading: boolean; /** the automatic montage waits (F3): «Смонтировать» */ montage?: boolean };
}) {
  const [, tick] = useState(0);
  useEffect(() => { if (!asr.busy) return; const id = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(id); }, [asr.busy]);
  if (state === "gate" && gate && !asr.busy) return (
    <div className="ed-capbar ed-capgate" role="region" aria-label={gate.montage ? tl("montage.editor.wp2.gate.montageTitle") : tl("montage.editor.wp2.gate.title")} data-testid="captions-gate" data-mode={gate.montage ? "montage" : "captions"}>
      <b className="text-base">{gate.montage ? tl("montage.editor.wp2.gate.montageTitle") : tl("montage.editor.wp2.gate.title")}</b>
      <LangPairPicker value={gate.pair} onChange={gate.setPair} />
      <span className="ed-sp" />
      <button type="button" className="btn-primary min-h-[48px] px-5 text-base" disabled={!ready} onClick={gate.make} data-testid="captions-gate-make">
        {ready ? (gate.montage ? tl("montage.editor.wp2.gate.montageGo") : tl("montage.list.make")) : gate.fileLoading ? tl("montage.editor.wp2.gate.waitFile") : tl("montage.editor.wp2.gate.needFile")}
      </button>
      <p className="w-full text-xs text-muted">{gate.montage ? tl("montage.editor.wp2.gate.montageHint") : tl("montage.editor.wp2.gate.hint")}</p>
    </div>
  );
  const rendering = !!exportState?.running || (want && !exportState?.url && !exportState?.error);
  if (state === "running" || asr.busy) return (
    <div className="ed-capbar" role="status" data-testid="captions-bar" data-state="running">
      <span className="ed-capbar-spin animate-spin motion-reduce:animate-none" aria-hidden="true" /><b>{tl("montage.capBar.working")}</b><span>{source && (!asr.busy || asr.source) ? source : asr.busy ? asrLabel(asr, duration) : tl("montage.capBar.waitFile")}</span>
    </div>
  );
  if (translateFailed && cards) return (
    <div className="ed-capbar" role="alert" data-testid="captions-bar" data-state="translate-failed">
      <b>{tl("montage.langs.translateFailedTitle")}</b>
      <button type="button" className="btn-ghost" onClick={onOpen} data-testid="captions-bar-open">{tl("montage.capBar.what")}</button>
    </div>
  );
  if ((state === "silent" || state === "failed") && !cards) return (
    <div className="ed-capbar" role="alert" data-testid="captions-bar" data-state={state}>
      <b>{state === "silent" ? tl("montage.speech.silentTitle") : tl("montage.capBar.failed")}</b>
      <button type="button" className="btn-ghost" onClick={onOpen} data-testid="captions-bar-open">{tl("montage.capBar.what")}</button>
    </div>
  );
  return (
    <div className="ed-capbar" role="status" data-testid="captions-bar" data-state={rendering ? "rendering" : exportState?.url && !want ? "downloaded" : "done"} data-tone="ok">
      <b className="text-base">{tl("montage.capBar.ready", { n: cards })}</b>
      {exportState?.error && !rendering && <span className="bad">{exportState.error}</span>}
      <span className="ed-sp" />
      <button type="button" className="btn-primary min-h-[48px] px-5 text-base" disabled={!ready || rendering} onClick={onDownload} data-testid="captions-download">
        {rendering ? tl("montage.capBar.rendering", { pct: Math.round((exportState?.progress ?? 0) * 100) }) : tl("montage.capBar.download")}
      </button>
    </div>
  );
}
