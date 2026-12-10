"use client";
/**
 * Монтаж через Claude внутри редактора (как в Social Assist). Браузер берёт стоп-кадры из локального файла и отправляет их
 * вместе с расшифровкой; видео и звук остаются в браузере. Код анимаций Claude выполняется только в песочнице-iframe
 * (непрозрачный origin, без сети, кроме шрифтов Google), положенной поверх предпросмотра.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { MONTAGE_PRESETS, composeMontageRequest, initialMontageBrief } from "@/lib/montage/presets";
import { api, errorMessage } from "@/lib/api-client";
import { SAFE_ZONE, animLabel, planWithTiming, safeZonePx, type ClaudeMontagePlan, type ClaudeWord, type VideoInfo } from "@/lib/montage/claude/plan";
import type { MontageAnim, Word } from "@/lib/montage/types";
import { bundledFaceData, isBundledFamily } from "@/lib/video-editor/client/fonts";
import { primaryFamily } from "@/lib/content/editor/fonts-catalog";
import { t, currentLocale } from "@/i18n";
import { MONTAGE_GENRES, type MontageGenre } from "@/lib/montage/claude/plan";
import { computeSignals, detectByRules, rulesAreSure, selectableGenres, speechRequired, stillCountForGenre, type GenreDetection } from "@/lib/montage/genre-detect";
import { applyOutcomeData, dataScalesOf, type MontageBrandData } from "@/lib/montage/outcome-scores";
import { wordSignature } from "@/lib/montage/link-match";
import { ASK_TEXT, applyLocalTip, montageScoreV1, type JudgeRubric, type MontageScoreSet, type Tip } from "@/lib/montage/scores";
import { judgeInput } from "@/lib/video-editor/judge-input";
import { FRAMES_ALLOWED_KEY, FRAMES_ALLOWED_OLD_KEYS, framesAllowedFrom } from "@/lib/video-editor/editor-ui";
import { GenreGuideBrowser, MontageScores, ShootTips } from "./montage-scores";
import { guideText } from "@/lib/montage/genre-guide";
import { referenceReport } from "@/lib/montage/reference-skeleton";
import { ReferenceApplied, ReferenceDrop, useMontageReference } from "./reference-drop";
import { measureSceneRate } from "@/lib/montage/frame-signals";
import { genreLimits, genreName, genrePreview, genreText, genreWhy } from "@/lib/montage/genre-copy";
import { createRunGate, isStopped, runMontage, startAutoRun, type RunToken } from "@/lib/video-editor/run-gate";
import type { SpeechOutcome } from "@/lib/video-editor/speech-source";

type Issue = { name: string; problems: string[] };
/** A text of a plaque under the pointer: the prop it shows and where it is (frame fractions; font size as a share of the height). */
export type TextHit = { name: string; key: string; x: number; y: number; w: number; h: number; fs: number; align: string };
type Box = { x: number; y: number; w: number; h: number };
type Measured = { issues: Issue[]; boxes: Record<string, Box> };
type Plan = ClaudeMontagePlan & { compileErrors?: { name: string; error: string }[] };
type Result = { planId?: string; plan: Plan; issues: Issue[]; note?: string; costCents: number; framesSent: number; framesRefused: number };
type Job = { status: "running"; elapsedSec: number } | { status: "done"; elapsedSec: number; result: Result } | { status: "error"; elapsedSec: number; code: string; message: string };

/** moments of a plaque's life where its footprint is read (entrance settled → exit) */
const FOOTPRINT_AT = [0.2, 0.4, 0.65, 0.9];
const FRAMES_KEY = FRAMES_ALLOWED_KEY;

/** each plaque remembers where it really paints (frame fractions); falls back to its declared layer box */
export function withBoxes(plan: Plan, boxes: Record<string, Box>, video: VideoInfo): Plan {
  return { ...plan, animations: plan.animations.map((a) => {
    const layer = a.fullscreen ? { x: 0, y: 0, w: 1, h: 1 } : { x: a.left / video.width, y: a.top / video.height, w: a.width / video.width, h: a.height / video.height };
    return { ...a, layer, box: a.fullscreen ? layer : boxes[a.name] ?? layer };
  }) };
}
/** a plaque that reaches into the caption band: reported so Claude moves it */
export function bandIssues(plan: Plan, band: { top: number; height: number } | undefined, video: VideoInfo): Issue[] {
  if (!band) return [];
  const top = band.top / video.height, bottom = (band.top + band.height) / video.height;
  return plan.animations.filter((a) => !a.fullscreen && a.box && a.box.y < bottom && a.box.y + a.box.h > top)
    .map((a) => ({ name: a.name, problems: [`плашка заходит на полосу титров (${Math.round(band.top)}–${Math.round(band.top + band.height)}px) — перенеси её выше или ниже полосы`] }));
}
/** a plaque painted outside the social-network safe zone (edge to edge, under the top bar, the caption area or the button column) — as in SA */
export function safeZoneIssues(plan: Plan, video: VideoInfo | null): Issue[] {
  if (!video) return [];
  const z = safeZonePx(video.width, video.height), e = 0.004;
  return plan.animations.flatMap((a) => {
    const b = a.box;
    if (a.fullscreen || !b) return [];
    const right = 1 - (b.y + b.h > SAFE_ZONE.rightFrom ? SAFE_ZONE.right : SAFE_ZONE.side);
    const off = b.x < SAFE_ZONE.side - e || b.x + b.w > right + e || b.y < SAFE_ZONE.top - e || b.y + b.h > 1 - SAFE_ZONE.bottom + e;
    return off ? [{ name: a.name, problems: [`плашка вне safe zone соцсетей — перенеси её внутрь (x ${z.left}–${b.y + b.h > SAFE_ZONE.rightFrom ? z.rightLow : z.right}px, y ${z.top}–${z.bottom}px)`] }] : [];
  });
}
/** Owner-facing wording for a check result (the raw problem text goes to the AI for the fix, not to the screen). */
function friendlyProblem(problems: string[]): string {
  const p = problems.join(" ");
  if (/дублирует титры/u.test(p)) return "повторяет титры — ИИ заменит на факт или цифру";
  if (/слишком (коротко|долго|часто)|перекрывает хук|много текста|последней секунде/u.test(p)) return "не по ритму ролика — ИИ поправит";
  if (/safe zone/u.test(p)) return t("montage.claude.outsideSafe");
  if (/титров/u.test(p)) return "закрывает титры — сдвиньте выше или ниже";
  if (/кода анимации/u.test(p)) return "не сработала — ИИ попробует исправить";
  if (/бренд|цвет|шрифт/iu.test(p)) return "не в цветах бренда";
  return "требует правки";
}
/** SA stillTimes (components/montage/claude-montage.tsx): 24 even stills (more for the dense genres) plus the edges; at most 40, thinned evenly keeping the first and the last. */
export function stillTimes(duration: number, count = 24) {
  const even = Array.from({ length: count }, (_, i) => ((i + 0.5) * duration) / count);
  const all = [...new Set([0.2, 0.8, ...even, duration - 2.5, duration - 1.2, duration - 0.3].filter((t) => t >= 0 && t < duration).map((t) => +t.toFixed(2)))].sort((a, b) => a - b);
  return all.length <= 40 ? all : Array.from({ length: 40 }, (_, i) => all[Math.round((i * (all.length - 1)) / 39)]);
}
const mergeIssues = (...lists: Issue[][]) => {
  const m = new Map<string, Set<string>>();
  for (const l of lists) for (const i of l) for (const p of i.problems) (m.get(i.name) ?? m.set(i.name, new Set()).get(i.name)!).add(p);
  return [...m].map(([name, s]) => ({ name, problems: [...s] }));
};
const toBase64 = (blob: Blob) => new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] ?? ""); r.onerror = () => fail(r.error); r.readAsDataURL(blob); });

/** Stills from the local file (object URL), 360 px wide JPEG (256 px for the genre check), as in SA. */
async function grabStills(url: string, times: number[], width = 360) {
  const v = document.createElement("video"); v.muted = true; v.preload = "auto"; v.src = url;
  await new Promise<void>((ok, fail) => { v.onloadeddata = () => ok(); v.onerror = () => fail(new Error("video")); });
  const c = document.createElement("canvas"); const w = width; c.width = w; c.height = Math.round((w * v.videoHeight) / v.videoWidth);
  const ctx = c.getContext("2d")!; const out: { t: number; jpeg: string }[] = [];
  for (const t of times) {
    await new Promise<void>((ok) => { v.onseeked = () => ok(); v.currentTime = t; });
    ctx.drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.72));
    if (blob) out.push({ t: +t.toFixed(2), jpeg: await toBase64(blob) });
  }
  v.removeAttribute("src"); v.load();
  return out;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type ClaudeMontageApi = ReturnType<typeof useClaudeMontage>;

export function useClaudeMontage({ projectId, canWrite, url, words, video, sourceTime, fontFamily, timing, captionBand, storedPlan, onApply, onSeek, say, initialFeedback, autoRun, autoFrames, initialRequest, onAutoDone, onAutoStart, waitWords, onNeedWords, initialGenre, referenceEnabled, speechConsent }: {
  /** the editor is still reading the speech in the browser: the automatic run waits for the words */
  waitWords?: boolean;
  /** SA onNeedWords: the plan needs the speech and there is none yet — the editor gets the words (stored on the server → this browser →
   *  our server); "words" = they are in the project, the run follows by itself; "silent" = the video has no speech (the person chooses) */
  onNeedWords?: () => Promise<SpeechOutcome>;
  /** SA MG7: the genre picked on a Reels idea; preselected in the genre step (one tap confirms), sent with an automatic run */
  initialGenre?: MontageGenre;
  /** SA MG6: the server switch MONTAGE_REFERENCE is on; off = no example zone and the montage request is unchanged */
  referenceEnabled?: boolean;
  /** Polar (owner's rule): the tick that lets the client's speech go to the AI for accurate captions (SA CAP1); absent = not asked here */
  speechConsent?: { on: boolean; set: (on: boolean) => void };
  /** the person already allowed the stills for these videos (the consent of «Ролик из материалов»): this run sends them */
  autoFrames?: boolean;
  /** an automatic run finished and its result is in the project: the editor saves a version */
  onAutoDone?: () => void;
  /** an automatic run is about to start (paid): the editor claims it on the server first — "taken" (another tab, browser or person
   *  already runs it) and "failed" (the claim did not reach the server) stop it, so it is never paid twice */
  onAutoStart?: () => Promise<"claimed" | "taken" | "failed">;
  /** a request brought from the post page («Попросить ИИ изменить»): prefilled, the person presses «Поправить» */
  initialFeedback?: string;
  /** `?auto=claude` (a fresh cut from materials): Claude's montage with graphics starts by itself once the video and words are loaded */
  autoRun?: boolean;
  /** the owner's task brought from the studio (motion style, caption language, what goes at the end) */
  initialRequest?: string;
  projectId: string; canWrite: boolean; url: string | null; words: Word[]; video: VideoInfo | null; sourceTime: number; fontFamily: string;
  /** animation timing and hand edits as the project has them */
  timing: MontageAnim[] | undefined;
  /** where the editor draws the brand captions (px in the output frame) */
  captionBand?: { top: number; height: number };
  /** the plan saved in the current version (code of the animations) */
  storedPlan: Plan | undefined;
  /** apply Claude's plan to the project (null = remove the Claude montage) */
  onApply: (plan: Plan | null) => void;
  onSeek: (sourceSec: number) => void;
  say: (text: string, tone?: "ok" | "bad" | "info") => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [runtimeErrors, setRuntimeErrors] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<"" | "stills" | "running" | "checking" | "fixing">("");
  const [error, setError] = useState("");
  const [spent, setSpent] = useState(0);
  // the person's text and the style are separate and add up (owner 09.12: a style click wiped his prompt)
  // P2-17 (09.12): the request and the style survive a reload of this project (sessionStorage); a link's request wins
  const reqKey = `gp-montage-req:${projectId}`;
  const [kept] = useState<{ brief?: string; styleId?: string | null } | null>(() => {
    try { const raw = typeof window === "undefined" ? null : sessionStorage.getItem(reqKey); return raw ? JSON.parse(raw) as { brief?: string; styleId?: string | null } : null; } catch { return null; }
  });
  // a stored request (doc.autoMontage.request = own text + the start screen's style, composeMontageRequest) is split back: the chip shows
  // the style it was made with, the box only the person's own words (lead 09.12: «Стиль бренда» shown for a «Динамичное промо» request)
  const [first] = useState(() => initialMontageBrief(initialRequest, kept));
  const [brief, setBrief] = useState(first.brief);
  const [styleId, setStyleId] = useState<string | null>(first.styleId);
  useEffect(() => { try { sessionStorage.setItem(reqKey, JSON.stringify({ brief, styleId })); } catch { /* private mode */ } }, [reqKey, brief, styleId]);
  // «Смонтировать заново» over a montage asks first: it rebuilds cuts, captions and plaques (hand edits stay in «Версии»)
  const [confirmRedo, setConfirmRedo] = useState(false);
  const request = composeMontageRequest(brief, styleId);
  const [feedback, setFeedback] = useState(initialFeedback ?? "");
  const [remember, setRemember] = useState(false);
  const [show, setShow] = useState(true);
  const [framesAllowed, setFramesAllowed] = useState(true);
  const [approved, setApproved] = useState<Set<string>>(() => new Set());
  const [elapsed, setElapsed] = useState(0);
  const [note, setNote] = useState("");
  const measureWaiters = useRef(new Map<number, (r: Measured) => void>());
  const frameWaiters = useRef(new Map<number, (b: ImageBitmap | null) => void>());
  const hitWaiters = useRef(new Map<number, (name: string | null) => void>());
  const textWaiters = useRef(new Map<number, (hit: TextHit | null) => void>());
  const faceWaiters = useRef(new Map<number, () => void>());
  const sentFaces = useRef(new Map<string, Promise<void>>());
  const familyWaiter = useRef<((list: string[]) => void) | null>(null);
  const loadWaiter = useRef<((errors: { name: string; error: string }[]) => void) | null>(null);
  const loadedPlan = useRef<Plan | null>(null);
  const cw: ClaudeWord[] = useMemo(() => words.filter((w) => !/^\[.*\]$/.test(w.text.trim())).map((w) => ({ w: w.text, s: +w.start.toFixed(2), e: +w.end.toFixed(2) })), [words]);
  const plan = storedPlan ?? null;
  const lang = currentLocale() === "lv" ? "lv" : "ru";

  // SA MG2: the genre is detected and confirmed with one tap BEFORE the plan call. Rules in code first (free, instant);
  // the server asks a cheap model only when they are unsure. Not for the automatic run (SA autoDetectGenre: !auto): the model picks it there.
  const [genre, setGenre] = useState<MontageGenre | null>(null);
  const [detection, setDetection] = useState<GenreDetection | null>(null);
  const [genreStatus, setGenreStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const genreRun = useRef(0);
  const pendingRun = useRef(false);
  /** the video has no speech: the person chooses «Смонтировать без титров» or the editor (never a montage error) */
  const [noSpeech, setNoSpeech] = useState(false);
  /** the person chose «Смонтировать без титров»: the plan goes without words */
  const allowNoSpeech = useRef(false);
  /** the automatic run was claimed on the server (paid once): a later «без титров» run is not claimed again */
  const autoClaimed = useRef(false);
  const reference = useMontageReference({ enabled: Boolean(referenceEnabled), projectId });
  const detectGenre = useCallback(async () => {
    if (!url || !video) return;
    const run = ++genreRun.current;
    setGenreStatus("loading"); setDetection(null); setGenre(null);
    let rules: GenreDetection | null = null;
    // SA: a genre from the idea wins when it is selectable for this video
    const preset = (d: GenreDetection, found: MontageGenre | null) => (initialGenre && selectableGenres(d.speechless).includes(initialGenre) ? initialGenre : found);
    try {
      const scene = await measureSceneRate(url, video.duration);
      const signals = computeSignals({ words: cw, durationSec: video.duration, width: video.width, height: video.height, request, sceneRate: scene?.sceneRate ?? null });
      rules = detectByRules(signals);
      if (rulesAreSure(rules)) {
        if (run === genreRun.current) { setDetection(rules); setGenre(preset(rules, rules.top[0].genre)); setGenreStatus("ready"); }
        return;
      }
      const times = Array.from({ length: 6 }, (_, i) => +(((i + 0.5) * video.duration) / 6).toFixed(2));
      const frames = framesAllowed ? await grabStills(url, times, 256).catch(() => []) : [];
      const result = await api<GenreDetection>(`/api/video/projects/${projectId}/genre`, { method: "POST", body: { language: lang, signals, words: cw.slice(0, 400), ...(request.trim() ? { request: request.trim().slice(0, 1000) } : {}), stills: frames.map((f) => f.jpeg), framesAllowed } });
      if (!Array.isArray(result?.top) || !result.top.length || !result.top.every((c) => (MONTAGE_GENRES as readonly string[]).includes(c.genre) && typeof c.confidence === "number")) throw new Error("GENRE");
      if (run !== genreRun.current) return;
      setDetection(result); setGenre(preset(result, result.decided ? result.top[0].genre : null)); setGenreStatus("ready");
    } catch {
      // SA §4.3 fallback: only the rules; the person sees three chips and chooses
      if (run === genreRun.current) { setDetection(rules ? { ...rules, decided: false } : null); setGenre(rules ? preset(rules, null) : null); setGenreStatus("error"); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one detection per video (SA); the request is read as it is at that moment
  }, [url, video, cw, projectId, framesAllowed, lang, initialGenre]);
  // a different video means a different genre; speech that appears or disappears re-arms the detection (SA)
  useEffect(() => { genreRun.current++; setGenreStatus("idle"); setDetection(null); setGenre(null); }, [url]);
  const hasWords = cw.length > 0;
  const hadWords = useRef(hasWords);
  useEffect(() => {
    if (hadWords.current === hasWords) return;
    hadWords.current = hasWords;
    if (genreStatus !== "idle") { genreRun.current++; setGenreStatus("idle"); setDetection(null); setGenre(null); }
  }, [hasWords, genreStatus]);
  useEffect(() => { if (!autoRun && canWrite && url && video && genreStatus === "idle") void detectGenre(); }, [autoRun, canWrite, url, video, genreStatus, detectGenre]);
  /** SA: the start button waits while the genre is looked for, and when the rules were unsure until the person has picked one */
  const genreBlocks = !autoRun && (genreStatus === "loading" || ((genreStatus === "ready" || genreStatus === "error") && !genre && Boolean(detection)));

  useEffect(() => {
    try { for (const k of FRAMES_ALLOWED_OLD_KEYS) localStorage.removeItem(k); } catch { /* storage off */ }
    if (autoRun && autoFrames) { setFramesAllowed(true); return; }
    try { setFramesAllowed(framesAllowedFrom(localStorage.getItem(FRAMES_KEY))); } catch { /* storage off */ }
  }, [autoRun, autoFrames]);
  // the brand kit for the sandbox (item.brand in every animation): colours by role, fonts, logo
  const [brand, setBrand] = useState<{ fonts?: { heading: string; body: string } } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ brand: { fonts: { heading: string; body: string } } }>(`/api/video/projects/${projectId}/claude/style`).then((r) => { if (live) setBrand(r.brand); }, () => { if (live) setBrand({}); });
    return () => { live = false; };
  }, [projectId]);
  // only the person's untick is remembered; ticking again forgets it (the default is ON)
  const allowFrames = (on: boolean) => { setFramesAllowed(on); try { if (on) localStorage.removeItem(FRAMES_KEY); else localStorage.setItem(FRAMES_KEY, "0"); } catch { /* storage off */ } };

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!frameRef.current || ev.source !== frameRef.current.contentWindow) return;
      const m = ev.data as { source?: string; type?: string; id?: number; bitmap?: ImageBitmap | null; list?: string[]; issues?: Issue[]; boxes?: Record<string, Box>; errors?: { name: string; error: string }[]; name?: string; error?: string };
      if (m?.source !== "montage-sandbox") return;
      if (m.type === "ready") setReady(true);
      else if (m.type === "loaded") { loadWaiter.current?.(m.errors ?? []); loadWaiter.current = null; }
      else if (m.type === "measured" && typeof m.id === "number") { measureWaiters.current.get(m.id)?.({ issues: m.issues ?? [], boxes: m.boxes ?? {} }); measureWaiters.current.delete(m.id); }
      else if (m.type === "frame" && typeof m.id === "number") { frameWaiters.current.get(m.id)?.(m.bitmap ?? null); frameWaiters.current.delete(m.id); }
      else if (m.type === "hit" && typeof m.id === "number") { hitWaiters.current.get(m.id)?.(m.name ?? null); hitWaiters.current.delete(m.id); }
      else if (m.type === "textAt" && typeof m.id === "number") { textWaiters.current.get(m.id)?.((m as { hit?: TextHit | null }).hit ?? null); textWaiters.current.delete(m.id); }
      else if (m.type === "faces-ready" && typeof m.id === "number") { faceWaiters.current.get(m.id)?.(); faceWaiters.current.delete(m.id); }
      else if (m.type === "families") { familyWaiter.current?.(m.list ?? []); familyWaiter.current = null; }
      else if (m.type === "runtime-error" && m.name) setRuntimeErrors((e) => ({ ...e, [m.name!]: m.error ?? "" }));
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, []);
  const post = useCallback((m: unknown) => frameRef.current?.contentWindow?.postMessage(m, "*"), []);
  const load = useCallback((p: Plan) => new Promise<{ name: string; error: string }[]>((ok) => {
    if (!video || !brand) return ok([]);
    loadWaiter.current = ok;
    loadedPlan.current = p;
    const family = (fontFamily || "").split(",")[0]?.replace(/["']/g, "").trim();
    const families = [...new Set([family, brand.fonts?.heading, brand.fonts?.body].filter((f): f is string => Boolean(f)))];
    post({ type: "load", plan: p, words: cw, video, t: sourceTime, editorCaptions: true, captionFont: fontFamily || "sans-serif", brand, fontsCss: families.map((f) => `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f)}:wght@400;600;700;800;900&display=swap`) });
    setTimeout(() => { if (loadWaiter.current === ok) { loadWaiter.current = null; ok([]); } }, 15000);
  }), [post, cw, video, sourceTime, fontFamily, brand]);

  // a saved plan (reload, another version): load it into the sandbox as soon as it is ready
  useEffect(() => { if (ready && plan && loadedPlan.current !== plan) void load(plan); if (ready && !plan && loadedPlan.current) { loadedPlan.current = null; post({ type: "enabled", on: false }); } }, [ready, plan, load, post]);
  useEffect(() => { if (ready && plan) post({ type: "time", t: sourceTime }); }, [ready, plan, sourceTime, post]);
  useEffect(() => { if (ready && plan) post({ type: "retime", timing: (timing ?? []).map((a) => ({ name: a.name, start: a.start, end: a.end, props: a.props, font: a.font, offset: a.offset })) }); }, [ready, plan, timing, post]);
  useEffect(() => { post({ type: "enabled", on: show && Boolean(plan) }); }, [show, plan, post]);

  /** The files of bundled brand fonts for the sandbox (it has no network): sent once per family, resolves when the sandbox has them registered. */
  const sendFaces = useCallback(async (families: string[]) => {
    const wanted = [...new Set(families.filter(isBundledFamily))];
    const fresh = wanted.filter((f) => !sentFaces.current.has(f));
    if (fresh.length) {
      const batch = (async () => {
        const data = (await Promise.all(fresh.map((f) => bundledFaceData(f)))).flat();
        if (!data.length) { fresh.forEach((f) => sentFaces.current.delete(f)); return; }
        await new Promise<void>((ok) => {
          const id = Math.floor(Math.random() * 1e9); faceWaiters.current.set(id, ok);
          post({ type: "faces", id, fontFaces: data.map((f) => ({ ...f, data: f.data.slice(0) })) });
          setTimeout(() => { if (faceWaiters.current.delete(id)) ok(); }, 5000);
        });
      })();
      fresh.forEach((f) => sentFaces.current.set(f, batch));
    }
    await Promise.all(wanted.map((f) => sentFaces.current.get(f)));
  }, [post]);
  // fonts the owner picked for plaques: their files go to the sandbox as soon as it is ready (the preview draws them like the export)
  const pickedFonts = [...new Set((timing ?? []).map((a) => a.font).filter((f): f is string => Boolean(f)))].sort().join("|");
  useEffect(() => { if (ready && plan && pickedFonts) void sendFaces(pickedFonts.split("|")); }, [ready, plan, pickedFonts, sendFaces]);
  useEffect(() => { if (!phase) return; const start = Date.now(); const id = setInterval(() => setElapsed(Math.round((Date.now() - start) / 1000)), 1000); return () => { clearInterval(id); setElapsed(0); }; }, [phase]);

  const current = useMemo(() => (plan ? { ...planWithTiming(plan, timing, video), compileErrors: plan.compileErrors } : null), [plan, timing, video]);
  // SA MG4: the scores are measured by code on the plan as the person left it (timeline timing, cuts), never by the model; the judge only adds two rubrics
  const [judge, setJudge] = useState<JudgeRubric | null>(null);
  const [judging, setJudging] = useState(false);
  const [tipBusy, setTipBusy] = useState(false);
  const judgeOff = useRef(false);
  // SA MG5: what the business's own published montages earned (numbers from the server); nothing until 3 are linked and measured
  const [brandData, setBrandData] = useState<MontageBrandData | null>(null);
  useEffect(() => { let live = true; api<MontageBrandData>(`/api/video/projects/${projectId}/outcomes`).then((d) => { if (live) setBrandData(d); }, () => undefined); return () => { live = false; }; }, [projectId]);
  const scores = useMemo<MontageScoreSet | null>(() => (current && video ? applyOutcomeData(montageScoreV1({ plan: current, words: cw, duration: video.duration, sourceText: `${cw.map((w) => w.w).join(" ")} ${request}`, judge }), brandData) : null), [current, video, cw, request, judge, brandData]);
  /** SA MG0: the plan's id from the server — revisions and the export are counted on it */
  const [planId, setPlanId] = useState<string | null>(null);
  /** One cheap text-only rating of the opening and the content (SA MONTAGE_JUDGE, on as on SA prod). Never blocks. */
  const rate = useCallback(async (p: ClaudeMontagePlan) => {
    if (judgeOff.current) return;
    // the opening after the plan's cuts, in the language of the words on screen (not the panel's UI language)
    const input = judgeInput(p, cw, lang);
    if (!input.hookText) return;
    setJudging(true);
    try {
      const answer = await api<{ enabled?: boolean; rubric?: JudgeRubric | null }>(`/api/video/projects/${projectId}/judge`, { method: "POST", body: input });
      if (answer.enabled === false) judgeOff.current = true;
      else if (answer.rubric) setJudge(answer.rubric);
    } catch { /* the scores simply stay without the reviewer */ } finally { setJudging(false); }
  }, [cw, projectId, lang]);

  // text checks at settled moments; the visible footprint of every plaque over its whole life (for the caption guard)
  const measure = useCallback((p: Plan) => new Promise<Measured>((ok) => {
    const id = Math.floor(Math.random() * 1e9); measureWaiters.current.set(id, ok);
    // SA: full-screen inserts are measured for their text only (safe zones); their footprint is the whole frame anyway
    post({ type: "measure", id, safe: SAFE_ZONE, samples: p.animations.flatMap((a) => FOOTPRINT_AT.filter((f) => !a.fullscreen || f === 0.65 || f === 0.9).map((f) => ({ name: a.name, t: a.startSec + (a.endSec - a.startSec) * f, boxOnly: f !== 0.65 && f !== 0.9 }))) });
    setTimeout(() => { if (measureWaiters.current.delete(id)) ok({ issues: [], boxes: {} }); }, 20000);
  }), [post]);

  // N1: «Остановить» — every run has a token; after a stop its result is dropped (nothing is written, no version is saved)
  const gate = useRef(createRunGate());
  // leaving the editor stops a running AI request: its answer is not written anywhere, the polling ends
  useEffect(() => { const g = gate.current; return () => g.stop(); }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refs and setters only
  const stop = useCallback(() => { gate.current.stop(); pendingRun.current = false; autoStarted.current = true; setAutoWaiting(false); setPhase(""); }, []);
  /** start the job on the server and wait for it (it takes minutes) */
  const call = useCallback(async (body: object, tk: RunToken): Promise<Result> => {
    const chk = () => gate.current.check(tk);
    const { jobId } = await api<{ jobId: string }>(`/api/video/projects/${projectId}/claude`, { method: "POST", body: { video, words: cw, captionBand, framesAllowed, ...body }, signal: tk.signal });
    chk();
    const deadline = Date.now() + 12 * 60_000;
    for (let misses = 0; ;) {
      await sleep(3000);
      chk();
      if (Date.now() > deadline) throw new Error("ИИ не ответил за 12 минут. Монтаж, который уже есть, сохранён — можно запустить правку ещё раз.");
      let j: Job;
      try { j = await api<Job>(`/api/video/projects/${projectId}/claude?job=${encodeURIComponent(jobId)}`, { signal: tk.signal }); misses = 0; }
      catch (e) { if (isStopped(e)) throw e; if (++misses > 5) throw e; continue; }
      chk();
      if (j.status === "done") { setSpent((s) => s + (j.result.costCents ?? 0)); return j.result; }
      if (j.status === "error") throw new Error(j.message);
    }
  }, [projectId, video, cw, captionBand, framesAllowed]);

  /** load into the sandbox, check frames; if something is off, let Claude fix it (at most two rounds) */
  const settle = useCallback(async (first: Result, tk: RunToken) => {
    const chk = () => gate.current.check(tk);
    let cur = first;
    for (let round = 0; ; round++) {
      chk();
      setPhase("checking");
      const compileErrors = (cur.plan.compileErrors ?? []).map((e) => ({ name: e.name, problems: [`ошибка кода анимации: ${e.error}`] }));
      const loadErrors = (await load(cur.plan)).map((e) => ({ name: e.name, problems: [`ошибка кода анимации: ${e.error}`] }));
      const measured = await measure(cur.plan);
      const boxed = video ? withBoxes(cur.plan, measured.boxes, video) : cur.plan;
      const found = mergeIssues(cur.issues ?? [], compileErrors, loadErrors, measured.issues, video ? bandIssues(boxed, captionBand, video) : [], safeZoneIssues(boxed, video));
      cur = { ...cur, plan: boxed };
      chk(); // stopped while checking: nothing goes into the project
      loadedPlan.current = boxed;
      setIssues(found); onApply(cur.plan);
      if (!found.length || round >= 2) return;
      setPhase("fixing");
      // SA: genre-rule remarks (pace, a second CTA) belong to the plan, not to one plaque: only the plaques' remarks get a frame
      const framed = found.filter((i) => cur.plan.animations.some((x) => x.name === i.name)).slice(0, 8);
      const frames = url && framesAllowed ? await grabStills(url, framed.map((i) => { const a = cur.plan.animations.find((x) => x.name === i.name)!; return a.startSec + (a.endSec - a.startSec) * 0.65; })) : [];
      chk();
      // a revise that never comes back must not hang the editor (06.12: «ИИ правит…» for 15 min): the applied plan stays
      try { cur = await call({ mode: "revise", plan: cur.plan, issues: found, frames: frames.map((f, k) => ({ name: framed[k].name, ...f })), ...(cur.planId ? { planId: cur.planId } : {}) }, tk); }
      catch (e) { if (isStopped(e)) throw e; say(`Мелкие правки не пришли (${errorMessage(e)}). Монтаж готов — можно сохранить или нажать «Поправить».`, "info"); return; }
    }
  }, [load, measure, call, onApply, url, captionBand, video, framesAllowed, say]);

  const fail = useCallback((e: unknown) => setError(errorMessage(e) || "Не получилось смонтировать. Попробуйте ещё раз."), []);
  const autoStarted = useRef(false);

  /** The words are missing: the editor gets them; a video without speech asks the person, a failure says what to do. */
  const needWords = useCallback(async (): Promise<SpeechOutcome["kind"]> => {
    if (!onNeedWords) { setNoSpeech(true); return "silent"; }
    setError(""); setNoSpeech(false);
    const out = await onNeedWords();
    if (out.kind === "silent") setNoSpeech(true);
    else if (out.kind === "failed") setError(t("montage.speech.montageFailed", { why: out.message }));
    return out.kind;
  }, [onNeedWords]);

  const run = useCallback(async (auto = false) => {
    if (!canWrite || !url || !video) return;
    if (!cw.length && speechRequired(genre ?? (auto ? initialGenre : null)) && !allowNoSpeech.current) {
      // SA: Автомонтаж needs the speech — the words come first and the plan call follows by itself
      pendingRun.current = true;
      if ((await needWords()) !== "words") pendingRun.current = false;
      return;
    }
    setError(""); setNoSpeech(false); setRuntimeErrors({}); setNote("");
    // the genre the person confirmed, else the one brought with the task (a Reels idea, the director of «Ролик из материалов»)
    const chosen = genre ?? (auto || autoRun ? initialGenre ?? null : null);
    const picked = chosen ? detection?.top.find((c) => c.genre === chosen) : undefined;
    const genreFields = chosen ? { genre: chosen, genreSource: detection?.decided && detection.top[0]?.genre === chosen ? "confirmed" : "changed", ...(picked ? { genreConfidence: picked.confidence } : {}) } : {};
    // N1: the steps run through `runMontage` (lib/video-editor/run-gate.ts) — «Остановить» between any two of them drops the rest
    await runMontage<Array<{ t: number; jpeg: string }>, Result>({
      gate: gate.current, setPhase,
      stills: async () => (framesAllowed ? grabStills(url, stillTimes(video.duration, stillCountForGenre(chosen, video.duration))) : []),
      ask: async (stills, tk) => {
        const r0 = await call({ mode: "plan", request, stills: stills ?? [], ...genreFields, ...(reference.skeleton ? { reference: reference.skeleton } : {}) }, tk);
        // a fresh cut from materials is already cut once on the server: a second cut here made the picture ragged (06.12)
        return auto ? { ...r0, plan: { ...r0.plan, cuts: [] } } : r0;
      },
      apply: async (r, tk) => {
        if (r.framesRefused) say(`Часть кадров (${r.framesRefused}) не отправлена ИИ: на них люди без разрешения или материал на удержании.`, "info");
        setJudge(null); setPlanId(r.planId ?? null);
        await settle(r, tk);
      },
      // the rating and the saved «Автомонтаж» version only for a run that was not stopped
      done: (r) => { void rate(r.plan); if (auto && onAutoDone) onAutoDone(); else say("Автомонтаж готов. Проверьте и сохраните версию.", "ok"); },
      fail: (e) => {
        fail(e);
        // the automatic run is claimed once: after a failure the person retries by hand, with the same task and genre
        if (auto) say(t("montage.auto.retry"), "info");
      },
    });
  }, [canWrite, url, video, cw, framesAllowed, request, call, settle, fail, say, onAutoDone, needWords, genre, rate, initialGenre, reference.skeleton, detection, autoRun]);
  // the words the editor recognised for a pressed «Смонтировать» have arrived: the plan call follows (SA)
  useEffect(() => { if (pendingRun.current && cw.length && !phase && !genreBlocks) { pendingRun.current = false; void run(false); } }, [cw.length, phase, genreBlocks, run]);
  // `?auto=claude` (a fresh cut from materials): starts once everything it needs is here — the sandbox, the brand kit (the
  // plaques are drawn in it), the video and the words. The address loses `auto` at once: a reload never pays for a second run.
  const [autoWaiting, setAutoWaiting] = useState(Boolean(autoRun));
  const onAutoStartRef = useRef(onAutoStart);
  onAutoStartRef.current = onAutoStart;
  const wordsAsked = useRef<"" | "asking" | "done">("");
  const [wordsTick, bump] = useState(0);
  // N1b: «Остановить» while the claim is on its way: nothing runs afterwards
  const claimAndRun = useCallback(() => {
    void startAutoRun({ gate: gate.current, claim: async () => { const r = onAutoStartRef.current ? await onAutoStartRef.current() : "claimed"; if (r === "claimed") autoClaimed.current = true; return r; }, run: () => run(true),
      onRefused: (why) => setError(why === "taken" ? t("montage.auto.taken") : t("montage.auto.claimFailed")) });
  }, [run]);
  useEffect(() => {
    if (!autoRun || autoStarted.current || !canWrite) return;
    if (plan) { autoStarted.current = true; setAutoWaiting(false); return; }
    if (!ready || !brand || !url || !video || phase || waitWords || wordsAsked.current === "asking") return;
    if (!cw.length && speechRequired(initialGenre) && !allowNoSpeech.current) {
      // 08.12: a draft without words (a file from the start screen, a post's video, Polar without the cloud text) never fails here —
      // the editor gets the words first (stored on the server → this browser → our server), then this effect starts the run
      if (wordsAsked.current) return;
      wordsAsked.current = "asking";
      void needWords().then((kind) => {
        wordsAsked.current = "done";
        // words: they are in the project now, the effect runs again and starts the montage; anything else ends the automatic start
        if (kind !== "words") { autoStarted.current = true; setAutoWaiting(false); }
        else bump((n) => n + 1);
      });
      return;
    }
    autoStarted.current = true;
    setAutoWaiting(false);
    try { const u = new URL(window.location.href); u.searchParams.delete("auto"); u.searchParams.delete("req"); u.searchParams.delete("frames"); window.history.replaceState(window.history.state, "", u.toString()); } catch { /* old browser: harmless */ }
    claimAndRun();
  }, [autoRun, ready, brand, canWrite, url, video, cw.length, plan, phase, run, waitWords, needWords, initialGenre, claimAndRun, wordsTick]);
  /** «Смонтировать без титров» (the video has no speech): the montage goes without words — claimed first when it is the automatic one */
  const runWithoutSpeech = useCallback(() => {
    allowNoSpeech.current = true; setNoSpeech(false); setError("");
    if (autoRun && !autoClaimed.current && !plan) claimAndRun(); else void run(false);
  }, [autoRun, plan, claimAndRun, run]);

  async function updateStyle(change: (s: { examples: { name: string; code: string; props?: Record<string, unknown>; approvedAt?: string }[]; learnedRules: string[] }) => object) {
    const cur = await api<{ style: { examples: { name: string; code: string; props?: Record<string, unknown>; approvedAt?: string }[]; learnedRules: string[] } }>(`/api/video/projects/${projectId}/claude/style`);
    await api(`/api/video/projects/${projectId}/claude/style`, { method: "PUT", body: change(cur.style) });
  }
  /** asked: the wording of an «ai» tip (SA applyTip); without it the person's own words from «Что поправить» */
  /** true only when the revision completed (N1c: a stopped or failed one renders nothing) */
  const revise = useCallback(async (asked?: string): Promise<boolean> => {
    const wording = (asked ?? feedback).trim();
    if (!current || !wording) return false;
    setError("");
    const out = await runMontage<undefined, Result>({
      gate: gate.current, setPhase, firstPhase: "fixing",
      ask: (_s, tk) => call({ mode: "revise", plan: current, feedback: wording, issues, ...(planId ? { planId } : {}) }, tk),
      apply: async (r, tk) => { setNote(r.note ?? ""); await settle(r, tk); },
      done: () => {
        if (asked === undefined && remember) void updateStyle((s) => ({ learnedRules: [...(s.learnedRules ?? []), wording].slice(-40) })).catch(fail);
        if (asked === undefined) setFeedback("");
      },
      fail,
    });
    return out === "done";
    // eslint-disable-next-line react-hooks/exhaustive-deps -- updateStyle reads only the project id
  }, [current, feedback, issues, remember, call, settle, fail, planId]);
  /** SA: one tap on «Что поднять» — a local tip edits the plan here (no model); an «ai» tip is an ordinary edit in words. */
  const applyTip = useCallback(async (tip: Tip) => {
    if (!current || tipBusy || phase) return;
    if (tip.ai && tip.ask) { await revise(ASK_TEXT[tip.ask]); return; }
    const next = applyLocalTip(current, tip);
    if (!next) return;
    setTipBusy(true);
    try { await Promise.race([load(next), new Promise<void>((ok) => setTimeout(ok, 5000))]); onApply(next); } finally { setTipBusy(false); }
  }, [current, tipBusy, phase, revise, load, onApply]);
  const approve = async (name: string) => {
    const a = current?.animations.find((x) => x.name === name);
    if (!a) return;
    try {
      await updateStyle((s) => ({ examples: [...(s.examples ?? []).filter((e) => e.name !== name), { name, code: a.code, props: a.props, approvedAt: new Date().toISOString() }].slice(-24) }));
      setApproved((x) => new Set(x).add(name));
    } catch (e) { fail(e); }
  };

  /** For the MP4 export: the font files the plaques use, then the plaque layer frame by frame. */
  const prepareExport = useCallback(async () => {
    if (!ready || !plan) return null;
    const list = await new Promise<string[]>((ok) => { familyWaiter.current = ok; post({ type: "families" }); setTimeout(() => { if (familyWaiter.current === ok) { familyWaiter.current = null; ok([]); } }, 3000); });
    // a frame snapshot cannot load fonts from the network: every bundled family the plaques use is embedded from its file
    const used = [...list, ...(timing ?? []).map((a) => a.font), brand?.fonts?.heading, brand?.fonts?.body, primaryFamily(fontFamily)].map((f) => primaryFamily(f ?? undefined)).filter((f): f is string => Boolean(f));
    await sendFaces(used);
    const frame = (sec: number) => new Promise<ImageBitmap | null>((ok) => {
      const id = Math.floor(Math.random() * 1e9); frameWaiters.current.set(id, ok);
      post({ type: "frame", id, t: sec });
      setTimeout(() => { if (frameWaiters.current.delete(id)) ok(null); }, 8000);
    });
    const done = () => post({ type: "time", t: sourceTime });
    return { frame, done };
  }, [ready, plan, post, sourceTime, timing, brand, fontFamily, sendFaces]);

  /** Which plaque is under a point of the preview (x, y in 0..1 of the frame); null when none is drawn there. */
  const hit = useCallback((x: number, y: number) => new Promise<string | null>((ok) => {
    if (!ready || !plan || !show) return ok(null);
    const id = Math.floor(Math.random() * 1e9); hitWaiters.current.set(id, ok);
    post({ type: "hit", id, x, y });
    setTimeout(() => { if (hitWaiters.current.delete(id)) ok(null); }, 1000);
  }), [ready, plan, show, post]);
  /** Which text of which plaque is under a point (double click → edit it in place); null when there is none. */
  const textAt = useCallback((x: number, y: number) => new Promise<TextHit | null>((ok) => {
    if (!ready || !plan || !show) return ok(null);
    const id = Math.floor(Math.random() * 1e9); textWaiters.current.set(id, ok);
    post({ type: "textAt", id, x, y });
    setTimeout(() => { if (textWaiters.current.delete(id)) ok(null); }, 1000);
  }), [ready, plan, show, post]);
  /** A ring around the plaque picked in the editor (never part of the export). */
  const select = useCallback((name: string | null) => post({ type: "select", name }), [post]);

  const reset = () => { setJudge(null); setPlanId(null); setIssues([]); setNote(""); onApply(null); };
  const busy = Boolean(phase);
  const busyText = !phase && autoWaiting ? t("montage.auto.waiting") : phase === "stills" ? "Готовлю кадры…" : phase === "running" ? "ИИ монтирует… обычно 2–5 минут" : phase === "checking" ? "Проверяю кадры…" : phase === "fixing" ? "ИИ правит найденное…" : "";

  // SA GenrePick (components/montage/genre-pick.tsx) with the panel's chips: confident — chosen in advance with spares; unsure — three equal chips; «Другой» lists all
  const refReport = reference.skeleton && current && video ? referenceReport(reference.skeleton, current, video.duration) : null;
  const genreSelectable = selectableGenres(detection?.speechless ?? false);
  const genreSuggested = (detection?.top ?? []).map((c) => c.genre).filter((g) => genreSelectable.includes(g));
  const genreLead = detection?.top[0];
  const genreDecided = genreStatus === "ready" && Boolean(detection?.decided && genreLead);
  const genreWhyText = genreDecided && genreLead ? (genreLead.why ?? genreWhy(lang, genreLead.whyCode)) : null;
  const genrePick = autoRun || genreStatus === "idle" ? null : genreStatus === "loading" ? (
    <p role="status" className="text-sm text-muted" data-testid="genre-pick" data-status="loading">{genreText(lang, "looking")}</p>
  ) : (
    <div className="space-y-1.5" data-testid="genre-pick" data-status={genreStatus} data-decided={genreDecided ? "yes" : "no"}>
      <p className="text-sm font-semibold">{genreStatus === "error" ? `${genreText(lang, "error")}:` : genreDecided && genreLead ? <>{genreText(lang, "likely")}: <b>{genreName(lang, genreLead.genre)}</b></> : `${genreText(lang, detection?.speechless ? "askNoSpeech" : "ask")}:`}</p>
      {genreWhyText && <p className="text-xs text-muted">{genreText(lang, "why")}: {genreWhyText}</p>}
      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={genreText(lang, "groupLabel")}>
        {genreSuggested.map((g) => (
          <button key={g} type="button" role="radio" aria-checked={genre === g} disabled={!canWrite || busy} onClick={() => setGenre(g)} data-genre={g}
            className={`chip min-h-[36px] border px-3 text-sm ${genre === g ? "border-primary bg-primary/10 text-ink" : "border-line bg-white hover:bg-stone-2"}`}>{genreName(lang, g)}</button>
        ))}
        <select className="input !w-auto min-h-[36px] text-sm" aria-label={genreText(lang, "otherLabel")} value={genre && !genreSuggested.includes(genre) ? genre : ""} disabled={!canWrite || busy}
          onChange={(e) => { if (e.target.value) setGenre(e.target.value as MontageGenre); }} data-testid="genre-pick-other">
          <option value="">{genreText(lang, "other")}</option>
          {genreSelectable.map((g) => <option key={g} value={g}>{genreName(lang, g)}</option>)}
        </select>
      </div>
      {genre && <p className="text-xs" data-testid="genre-pick-preview"><b>{genreText(lang, "willGet")}:</b> {genrePreview(lang, genre)}</p>}
      {genre && <details className="text-xs" data-testid="genre-pick-shoot"><summary className="cursor-pointer">{guideText(lang, "filmTitle")}</summary><ShootTips language={lang} genre={genre} /></details>}
      {genre && genreLimits(lang, genre) && <p className="text-xs text-muted"><b>{genreText(lang, "wontHave")}:</b> {genreLimits(lang, genre)}</p>}
    </div>
  );

  const overlay = (
    <iframe ref={frameRef} src="/montage-sandbox/index.html" sandbox="allow-scripts" title="Анимации монтажа" aria-hidden="true" tabIndex={-1} data-testid="claude-sandbox"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0, pointerEvents: "none", background: "transparent", colorScheme: "normal", display: plan && show ? "block" : "none" }} />
  );

  const panel = (
    <div className="card space-y-3 p-4" data-testid="claude-montage">
      <div>
        <h3 className="text-base font-semibold">Автомонтаж</h3>
        <p className="mt-1 text-sm text-muted">Склейки, титры и анимации в стиле бренда. Выберите стиль или опишите свой.</p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Стиль монтажа">
        {MONTAGE_PRESETS.map((pr) => (
          <button key={pr.id} type="button" disabled={!canWrite || busy} aria-pressed={styleId === pr.id} onClick={() => setStyleId(styleId === pr.id ? null : pr.id)}
            className={`chip min-h-[36px] border px-3 text-sm ${styleId === pr.id ? "border-primary bg-primary/10 text-ink" : "border-line bg-white hover:bg-stone-2"}`}>{pr.label}</button>
        ))}
      </div>
      <label className="block text-sm font-semibold">Что сделать
        <textarea className="input mt-1 min-h-[80px] font-normal" value={brief} maxLength={1500} onChange={(e) => setBrief(e.target.value)} disabled={!canWrite || busy} placeholder="Что сделать. Стиль выше добавится к этому тексту." />
      </label>
      {speechConsent && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={speechConsent.on} onChange={(e) => speechConsent.set(e.target.checked)} disabled={!canWrite || busy} data-testid="speech-consent" />
          <span>Клиент согласен: его речь распознаёт ИИ для точных титров.</span>
        </label>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={framesAllowed} onChange={(e) => allowFrames(e.target.checked)} disabled={!canWrite || busy} data-testid="claude-frames-ok" />
        <span>Можно показать ИИ кадры из видео: в кадре только наши люди, без клиентов и здоровья.</span>
      </label>
      {!plan && genrePick}
      {!plan && <GenreGuideBrowser language={lang} />}
      {!plan && referenceEnabled && canWrite && <ReferenceDrop language={lang} r={reference} />}
      <div className="flex flex-wrap items-center gap-2">
        {confirmRedo && plan ? (
          <div className="w-full space-y-2 rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm" role="alert" data-testid="claude-redo-confirm">
            <p>{t("montage.editor.wp2.redoConfirm")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-[44px]" onClick={() => { setConfirmRedo(false); void run(false); }} data-testid="claude-redo-yes">{t("montage.editor.wp2.redoYes")}</button>
              <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setConfirmRedo(false)}>{t("montage.editor.wp2.redoNo")}</button>
            </div>
          </div>
        ) : <button type="button" className="btn-primary min-h-[44px]" onClick={() => (plan ? setConfirmRedo(true) : void run(false))} disabled={!canWrite || busy || !url || !video || genreBlocks} data-testid="claude-run">{plan ? "Смонтировать заново" : "Смонтировать"}</button>}
        {plan && <button type="button" className="btn-ghost min-h-[44px]" onClick={reset} disabled={busy}>Убрать монтаж ИИ</button>}
        {!url && <span className="text-sm text-muted">Сначала подключите видеофайл.</span>}
      </div>
      {busyText && <p role="status" className="text-sm">{busyText} {elapsed > 0 && `· ${elapsed} с`}</p>}
      {error && <p role="alert" className="text-sm text-bad-text">{error}</p>}
      {noSpeech && !busy && (
        <div className="space-y-2 rounded-xl border border-line p-3 text-sm" role="alert" data-testid="no-speech">
          <p>{t("montage.speech.silentMontage")}</p>
          {canWrite && <button type="button" className="btn-primary min-h-[44px]" onClick={runWithoutSpeech} data-testid="no-speech-run">{t("montage.speech.runWithout")}</button>}
        </div>
      )}
      {spent > 0 && <p className="text-xs text-muted">Потрачено в этом сеансе: {(spent / 100).toFixed(2)} €</p>}
      {plan && current && (
        <div className="space-y-3 border-t border-line pt-3">
          <p className="text-sm">{note || plan.summary}</p>
          {refReport && <ReferenceApplied language={lang} report={refReport} />}
          {scores && <MontageScores language={lang} scores={scores} judging={judging} busy={tipBusy || busy} readOnly={!canWrite} onApply={(tip) => void applyTip(tip)} />}
          {!!plan.limits?.length && <p className="text-xs text-muted" data-testid="claude-limits">{t("montage.claude.limits")}: {plan.limits.join(" · ")}</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Показывать анимации поверх</label>
          <p className={clsx("text-sm", issues.length ? "text-warn-text" : "text-muted")} data-testid="claude-issues">
            {issues.length ? `Проверка: ${issues.map((i) => `«${i.name}» ${friendlyProblem(i.problems)}`).join(" · ")}` : "Проверка: всё в порядке"}
          </p>
          <ul className="space-y-1">
            {current.animations.map((a) => (
              <li key={a.name} className="flex flex-wrap items-center gap-2 text-sm">
                <button type="button" className="btn-quiet !px-2" onClick={() => onSeek(a.startSec + 0.01)}>{a.startSec.toFixed(1)}–{a.endSec.toFixed(1)} с · {animLabel(a)}</button>
                {runtimeErrors[a.name] && <em className="text-bad-text">не сработала — нажмите «Поправить» или уберите её</em>}
                {canWrite && <button type="button" className="btn-ghost !min-h-[32px] !px-2 text-xs" onClick={() => void approve(a.name)} disabled={approved.has(a.name)}>{approved.has(a.name) ? "Запомнено как образец" : "Запомнить как образец стиля"}</button>}
              </li>
            ))}
          </ul>
          {canWrite && <>
            <label className="block text-sm font-semibold">Что поправить
              <textarea className="input mt-1 min-h-[60px] font-normal" value={feedback} maxLength={2000} onChange={(e) => setFeedback(e.target.value)} disabled={busy} placeholder="Например: первую фразу крупнее, в конце показать адрес" />
            </label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Запомнить как правило бренда</label>
            <button type="button" className="btn-ghost min-h-[40px]" onClick={() => void revise()} disabled={busy || !feedback.trim()}>Поправить</button>
          </>}
        </div>
      )}
    </div>
  );

  /** SA MG0/MG5: tell the server this montage was exported (numbers only); never blocks or fails the export. */
  const reportExport = useCallback((info: { exportSec: number; outputSec: number; cuts: number; animations: number; zooms: number; captionCards: number }) => {
    if (!planId || !plan) return;
    const { exportSec, ...final } = info;
    const shown = scores;
    const claimed = shown ? dataScalesOf(shown) : null;
    const summary = shown ? { hook: shown.scores.hook.value, tempo: shown.scores.tempo.value, sell: shown.scores.sell.value, judge: shown.judge === "used", tips: shown.tips.length, warnings: shown.warnings.length, ...(claimed?.hook ? { hookData: true } : {}), ...(claimed?.sell ? { sellData: true } : {}) } : undefined;
    const wordSig = wordSignature(cw.map((w) => w.w).join(" "));
    void api(`/api/video/projects/${projectId}/runs/${planId}`, { method: "PATCH", body: { exportSec, final, ...(summary ? { scores: summary } : {}), ...(wordSig.length ? { wordSig } : {}) } }).catch(() => undefined);
  }, [planId, plan, scores, cw, projectId]);

  // SA auto-run dialog (07.12 WP9): its steps, the result's scores and «Переделать с пожеланием» read these
  const scoresView = scores ? <MontageScores language={lang} scores={scores} judging={judging} busy={tipBusy || busy} readOnly={!canWrite} onApply={(tip) => void applyTip(tip)} /> : null;
  return { reportExport, overlay, panel, active: Boolean(plan), prepareExport, hit, textAt, select, ready, busy, busyText, shown: show && Boolean(plan), phase, elapsed, error, autoWaiting, revise, scoresView, stop, noSpeech, runWithoutSpeech };
}
