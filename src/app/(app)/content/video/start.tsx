"use client";
/**
 * «Новый ролик» — ONE start screen for every new video (owner 09.12: «если захотел — смонтировал, захотел только протитровать — только
 * протитровал»; audit P0-3: no more N projects from N files, no second «Ролик из видео в боте» card with other logic):
 *   1. videos from this device (drop / pick) and/or «Из Материалов» — one list;
 *   2. each video has ONE plain toggle «Основное · речь» / «Подсъём» (owner 13.12: «вот это основное видео (речь), остальное — картинка»):
 *      the first clip is «Основное» at once, the text sets them («за основу возьми IMG_2454», «основное — второе видео»; the AI maps
 *      descriptions too) and a tap wins; listening is only a quiet hint under the name; «Понял так: …» says the result. The build gets
 *      every clip's role exactly (clip-roles.tsx); «целиком» is a separate small mark;
 *   3. «Язык видео» / «Язык титров» — one control, remembered per business, used by both buttons;
 *   4. own text (optional) + style chips — the style is ADDED to the text (composeMontageRequest), never replaces it;
 *   5. ONE button «Сделать» (owner 12.12: «тебе по запросу всё это понимать надо. я всё пишу конкретно там») and one line of what will be
 *      done, read from the text + the files («Видео целиком · плашки Polar · титры LV»), each part tappable (lib/video-editor/intent.ts:
 *      phrases at once, the AI reading after a pause). Captions only → the main video as is (the editor or the server captions build);
 *      anything else → ONE server build (device files go to «Материалы», speech on the server, cuts or the whole video, b-roll, captions,
 *      music AND the brand's plaques — the project is complete when the job ends, the tab may be closed). Phase and % stay visible; a
 *      reload follows the running build.
 * Everything survives a reload / «назад» (sessionStorage; picked device files in IndexedDB). Links from Студия / Материалы
 * (`?asset=…&biz=…&lang=…&brief=…`) land here prefilled and scrolled into view.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, ApiError, errorMessage } from "@/lib/api-client";
import { probeVideoFile } from "@/lib/video-editor/client/media";
import { deleteFile, getFile, putFile, sourceKey } from "@/lib/video-editor/client/idb";
import { wordsFromPaste } from "@/lib/video-editor/transcript";
import { withWords } from "@/lib/video-editor/engine";
import type { MontageProject, Palette, MontageStyle } from "@/lib/montage/types";
import { Icon } from "@/components/ui";
import { applySavedStyle, deleteSavedStyle, readSavedStyles, renameSavedStyle, type SavedStyle } from "@/lib/video-editor/saved-styles";
import { useBrandCard } from "@/components/content/brand-style-card";
import { t } from "@/i18n";
import { captionsOnlyHref, DROPPED_FILE_KEY, DROPPED_PARAM } from "@/lib/video-editor/speech-source";
import { defaultPair, readLangPair, saveLangPair, type LangPair } from "@/lib/video-editor/caption-langs";
import { MONTAGE_PRESETS, composeMontageRequest } from "@/lib/montage/presets";
import {
  NEW_VIDEO_LIMITS, captionsRoute, clearNewVideo, fileProblem, allRolesForBuild, clipRoles, mainOfRoles, tapClip, montageOrder, montageProblems, newFileKey, NEW_VIDEO_LAST_KEY, readNewVideo, saveNewVideo,
  openWhenFinished, serverPercent, uploadPercent, type MaterialItem, type NewItem, type NewVideoProblem,
} from "@/lib/video-editor/new-video";
import type { ClipRole } from "@/lib/video-editor/listen";
import { ClipHint, ClipToggle, heardLanguage, understoodText, useListening } from "./clip-roles";
import { intentChipClass } from "./intent-chip";
import { intentParts, mergeSignals, resolveIntent, roughClipPick, roughSignals, type ClipPick, type IntentOverrides, type IntentPart, type IntentSignals } from "@/lib/video-editor/intent";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { LangPairPicker } from "./lang-pair";
import { MaterialPicker, durText, materialPreviewItem, sizeText, type VideoMaterial } from "./from-materials";
import { MediaPreview, MediaThumb, type PreviewItem } from "@/components/content/media-preview";

type Lang = "lv" | "ru" | "en";
type BizId = "polar" | "homestory";
type Biz = { id: BizId; name: string };
/** Per business: the brand style pack's montage style, output frame and music settings (`projectDefaults`). */
type Defaults = { style: unknown; frame: { format: string; fit: string; pan: number }; music: Record<string, unknown>; defaultTrack?: { id: string; name: string } | null; label?: string };
type Props = {
  businesses: Biz[]; defaults: Record<string, Defaults>; languages?: Record<string, Lang>;
  /** videos of «Материалы» the person may use (newest first) */
  materials?: VideoMaterial[];
  /** a link from Студия / Материалы: `asset` ids, business, the CAPTION language (the post's), the text */
  pre?: { assets?: string[]; biz?: string; capLang?: Lang; speechLang?: Lang; brief?: string; mode?: "montage" | "captions" };
  /** files already read (a render test) */
  initial?: { files: File[]; metas: Array<{ duration: number }> };
};
type Job = { status: "running"; stage: string; note?: string; progress?: number; elapsedSec: number; captionsOnly?: boolean } | { status: "done"; elapsedSec: number; result: { url: string; title: string; projectId: string; version: number; words: number; speech?: "ok" | "no_speech" | "failed"; inserts?: number; captionsOnly?: boolean } } | { status: "error"; elapsedSec: number; message: string };
/** a finished build that has something to say before the editor opens (no captions): the person reads it and opens the reel */
type Done = { url: string; title: string; speech: "no_speech" | "failed"; inserts: number };
/** what the screen shows while something runs: the step, its %, whether the tab may be closed */
type Run = { step: "upload" | "server" | "error"; pct: number; label: string; closable: boolean; message?: string };

const LAST_BIZ_KEY = "gp-video-last-biz";
const hasVideo = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes("Files");
const firstFamily = (stack: string) => stack.split(",")[0]?.replace(/["']/g, "").trim() ?? "";
const store = () => (typeof sessionStorage === "undefined" ? null : sessionStorage);
const matItem = (m: VideoMaterial): MaterialItem => ({ key: `m-${m.id}`, kind: "material", materialId: m.id, assetId: m.assetId, name: m.name, bytes: m.bytes, duration: m.durationSec, business: m.business, ...(m.speechWords ? { speechWords: m.speechWords } : {}) });
let seq = 0;
const fileKey = () => `f-${Date.now().toString(36)}-${(seq++).toString(36)}`;

function problemText(p: NewVideoProblem): string {
  switch (p.code) {
    case "too_many": return t("montage.start.wp1.errTooMany", { n: NEW_VIDEO_LIMITS.maxItems });
    case "too_big": return t("montage.start.wp1.errTooBig", { name: p.name ?? "", gb: NEW_VIDEO_LIMITS.maxUploadBytes / 1024 ** 3 });
    case "too_long": return t("montage.start.wp1.errTooLong", { name: p.name ?? "", min: NEW_VIDEO_LIMITS.maxClipSec / 60 });
    case "total_long": return t("montage.start.wp1.errTotalLong", { min: NEW_VIDEO_LIMITS.maxTotalSec / 60 });
    case "not_video": return t("montage.start.wp1.errNotVideo", { name: p.name ?? "" });
    default: return t("montage.start.wp1.errEmpty", { name: p.name ?? "" });
  }
}
/** The default track of the business (library) goes into a new project's music settings; nothing when none is set. */
function startMusicDoc(d?: Defaults) {
  return d?.defaultTrack ? { music: { name: d.defaultTrack.name.slice(0, 200), trackId: d.defaultTrack.id, ...d.music } } : {};
}

export function VideoStart({ businesses, defaults, languages, materials = [], pre, initial }: Props) {
  const router = useRouter();
  const section = useRef<HTMLElement>(null);
  const montageBtn = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const transcriptInput = useRef<HTMLInputElement>(null);
  /** picked device files by item key (the File itself; its description is in `items`) */
  const files = useRef(new Map<string, File>());
  const initialItems = useMemo<NewItem[]>(() => (initial?.files ?? []).map((f, i) => {
    const key = `init-${i}`;
    files.current.set(key, f);
    return { key, kind: "file", name: f.name, bytes: f.size, duration: initial?.metas[i]?.duration ?? null };
  }), [initial]);
  const [business, setBusinessRaw] = useState<BizId>(businesses[0].id);
  const brandLang = (b: string) => languages?.[b] ?? "ru";
  const [pair, setPairRaw] = useState<LangPair>(() => defaultPair(null, brandLang(businesses[0].id)));
  /** «Язык видео» chosen by the person (a tap, the link, the text): wins; untouched → it follows the language heard in the clips (live 13.12) */
  const [speechMine, setSpeechMine] = useState(false);
  const setPair = (p: LangPair) => { if (p.speech !== pair.speech) setSpeechMine(true); setPairRaw(p); saveLangPair(business, p); };
  const [items, setItems] = useState<NewItem[]>(initialItems);
  /** the person's taps on the clips (item key → talks / only the picture); every other clip is what the server heard (owner 13.12) */
  const [mineRoles, setMineRoles] = useState<Record<string, ClipRole>>({});
  const [brief, setBrief] = useState("");
  const [styleId, setStyleId] = useState<string | null>(MONTAGE_PRESETS[0].id);
  const [script, setScript] = useState("");
  const [transcript, setTranscript] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState<"" | "read" | "captions" | "montage" | "manual">("");
  const [problems, setProblems] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [drag, setDrag] = useState(false);
  const [showMat, setShowMat] = useState(false);
  /** owner 15.12: a picked material's thumbnail opens it large (the list as it was when opened: a removed one can be added back there) */
  const [itemPreview, setItemPreview] = useState<{ items: PreviewItem[]; at: number } | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [saved, setSaved] = useState<SavedStyle[]>([]);
  const [savedPick, setSavedPick] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [renameErr, setRenameErr] = useState("");
  const card = useBrandCard({ businessName: (b) => businesses.find((x) => x.id === b)?.name, onSaved: () => router.refresh() });
  /** the person's taps on the line «что будет сделано» (a link «+ Создать → Только титры» starts as captions only) */
  const [overrides, setOverrides] = useState<IntentOverrides>(() => (pre?.mode === "captions" ? { whole: true, wholeAt: 0, plaques: false, broll: false } : {}));
  /** the AI reading of the text (null = not asked / not back yet); `for` = the text it was read from */
  const [aiRead, setAiRead] = useState<{ for: string; signals: IntentSignals; pick?: ClipPick } | null>(null);
  const [reading, setReading] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const request = composeMontageRequest(brief, styleId);
  // every pool video is listened to on the server (stored words at once, the rest in the background: «Слушаю видео 3/7…»)
  const listenIds = useMemo(() => items.filter((i): i is MaterialItem => i.kind === "material").map((i) => i.materialId), [items]);
  // one video alone needs no listening here (it is the main one; «Только титры» may never need the server's words)
  // untouched «Язык видео»: listened without a forced language; the language heard preselects it (the person's own pick wins)
  const listening = useListening(business, listenIds, speechMine ? pair.speech : null, items.length > 1);
  const heardLang = heardLanguage(listening.heard, listenIds);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the untouched pick follows what listening heard, once per change
    if (!speechMine && heardLang) setPairRaw((p) => (p.speech === heardLang ? p : { ...p, speech: heardLang }));
  }, [speechMine, heardLang]);
  const heardOf = (it: NewItem) => (it.kind === "material" ? listening.heard[it.materialId] ?? null : null);
  // owner 13.12: ONE plain mark per clip («Основное · речь» / «Подсъём»), decided at once — the text's mapping («за основу IMG_2454»,
  // «основное — второе видео»), else the first clip; listening only flips these defaults until the person touches a toggle
  const keys = items.map((i) => i.key);
  const names = items.map((i) => i.name);
  const roughPick = useMemo(() => roughClipPick(brief, names), [brief, names.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps -- names by value
  const aiPick = aiRead && aiRead.for === brief.trim() ? aiRead.pick ?? null : null;
  const textPick: ClipPick = aiPick && (aiPick.main.length || aiPick.broll.length) ? aiPick : aiPick?.moments ? { ...roughPick, moments: aiPick.moments } : roughPick;
  // «за основу IMG_2454»: the base leads the reel (first in the build); spoken moments may come from any «Основное» clip
  const baseKey = (textPick.base ?? []).map((k) => keys[k]).find(Boolean) ?? null;
  const named = { main: textPick.main.map((k) => keys[k]).filter(Boolean), broll: textPick.broll.map((k) => keys[k]).filter(Boolean) };
  const heardRole = (k: string): ClipRole | null => { const it = items.find((i) => i.key === k); const h = it ? heardOf(it) : null; return h?.state === "speaking" ? "speaking" : h?.state === "broll" ? "broll" : null; };
  const roles = clipRoles(keys, { taps: mineRoles, named, heard: heardRole, preferMain: baseKey });
  const main = mainOfRoles(keys, roles, baseKey);
  const mainItem = items.find((i) => i.key === main) ?? null;
  const others = items.filter((i) => i.key !== main);
  const broll = others.filter((i) => roles[i.key] !== "speaking");
  /** one tap: «Основное» ↔ «Подсъём»; from now on the whole picture is the person's (listening changes nothing) */
  const flip = (it: NewItem) => setMineRoles(tapClip(roles, it.key));
  // the text names clips → the person's earlier taps give way to the text (a later manual tap still wins until the text names them
  // differently); the clips the text does not name keep following listening (owner 13.12: never frozen as the picture)
  const namedKey = named.main.length || named.broll.length ? `${named.main.join(",")}|${named.broll.join(",")}` : "";
  const appliedNamed = useRef<string | null>(null);
  useEffect(() => {
    if (!restored) return;
    const first = appliedNamed.current === null;
    const changed = namedKey !== appliedNamed.current;
    appliedNamed.current = namedKey;
    if (first || !changed || !namedKey) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the toggles follow the text once per change of what it names
    setMineRoles({});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per change of the mapping
  }, [restored, namedKey]);
  // what will be done: the phrases at once, the AI reading once it is back for THIS text; the languages it names go to the pair (below)
  const signals = useMemo(() => mergeSignals(roughSignals(brief), aiRead && aiRead.for === brief.trim() ? aiRead.signals : null), [brief, aiRead]);
  // «other material» for the intent is every other clip (talking or not): a single long video alone is what «целиком» is for
  const intent = resolveIntent({ ...signals, captionLang: null, speechLang: null }, { brollCount: others.length, mainSec: mainItem?.duration ?? null }, pair, overrides);

  const setBusiness = useCallback((b: BizId, remember = true) => {
    setBusinessRaw(b); setSavedPick(null); setSpeechMine(false);
    // one pair per business (P1-2): the last pick of THIS business, else its brand language; never the previous business's pair
    setPairRaw(defaultPair(readLangPair(b), brandLang(b)));
    // a video of another business never goes into this one's reel
    setItems((xs) => {
      const next = xs.filter((x) => x.kind !== "material" || !x.business || x.business === b);
      if (next.length < xs.length) setNote(t("montage.start.wp1.droppedOtherBiz", { n: xs.length - next.length }));
      return next;
    });
    if (remember) try { localStorage.setItem(LAST_BIZ_KEY, b); } catch { /* private mode */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- languages are static props
  }, []);
  const changeItems = (next: NewItem[]) => { setItems(next); setMineRoles((m) => Object.fromEntries(Object.entries(m).filter(([k]) => next.some((i) => i.key === k)))); };

  // ---- restore: a link from Студия / Материалы, else what was on this screen before the reload; then a running build
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only storage
    setSaved(readSavedStyles());
    const u = new URL(window.location.href);
    const fromLink = (pre?.assets ?? []).map((id) => materials.find((m) => m.assetId === id || m.id === id)).filter((m): m is VideoMaterial => !!m && !m.lost).slice(0, NEW_VIDEO_LIMITS.maxItems);
    const okBiz = (b?: string | null): b is BizId => !!b && businesses.some((x) => x.id === b);
    // one saved slot per business: the link's / last used business, else the old single slot
    const lastBiz = (() => { try { return store()?.getItem(NEW_VIDEO_LAST_KEY) ?? null; } catch { return null; } })();
    const s = readNewVideo(store(), okBiz(pre?.biz) ? pre.biz : okBiz(lastBiz) ? lastBiz : null) ?? readNewVideo(store());
    void (async () => {
      // a link that only names the business («?biz=») keeps what was picked there; only a link with content replaces it
      const linked = !!(fromLink.length || pre?.assets?.length || pre?.brief || pre?.mode || pre?.capLang || pre?.speechLang);
      if (linked) {
        // the link replaces what was on the screen: device files kept for it are freed (no orphans in IndexedDB)
        for (const it of s?.items ?? []) if (it.kind === "file") void deleteFile(newFileKey(it.key));
        const missing = (pre?.assets?.length ?? 0) - fromLink.length;
        if (missing > 0) setNote(t("montage.start.wp1.linkMissing", { n: missing }));
        // the business of the linked videos wins over the link's / header's (lead 09.12: a HomeStory video never becomes a Polar reel)
        const own = fromLink.map((m) => m.business).find(okBiz);
        const b = own ?? (okBiz(pre?.biz) ? pre.biz : undefined);
        if (b) setBusiness(b, false);
        const its = fromLink.filter((m) => !m.business || !b || m.business === b).map(matItem);
        setItems(its); setMineRoles({});
        if (pre?.brief) setBrief(pre.brief.trim().slice(0, 1500));
        // the post's language is the CAPTIONS language; the speech stays this business's remembered «Язык видео»
        if (pre?.capLang || pre?.speechLang) {
          const bb = b ?? businesses[0].id, base = defaultPair(readLangPair(bb), brandLang(bb));
          setPairRaw({ speech: pre.speechLang ?? base.speech, captions: pre.capLang ?? pre.speechLang ?? base.captions });
          if (pre.speechLang) setSpeechMine(true);
        }
        // the link is used once: a reload keeps the person's changes (sessionStorage), not the link's prefill
        for (const k of ["asset", "biz", "lang", "capLang", "speechLang", "brief", "mode"]) u.searchParams.delete(k);
        window.history.replaceState(window.history.state, "", u.toString());
        // «+ Создать → Только титры / Монтаж»: that button gets the focus; the drop zone when there is no video yet
        requestAnimationFrame(() => {
          section.current?.scrollIntoView({ block: "start" });
          (fromLink.length ? montageBtn.current : input.current)?.focus({ preventScroll: true });
        });
        if (s?.jobId) follow(s.jobId);
      } else if (s && !initial) {
        if (okBiz(pre?.biz)) { setBusiness(pre.biz, false); u.searchParams.delete("biz"); window.history.replaceState(window.history.state, "", u.toString()); }
        else if (okBiz(s.business)) setBusiness(s.business, false);
        else try { const last = localStorage.getItem(LAST_BIZ_KEY); if (okBiz(last) && last !== businesses[0].id) setBusiness(last, false); } catch { /* none */ }
        const back: NewItem[] = [];
        const lost: string[] = [];
        for (const it of s.items) {
          if (it.kind === "material") { back.push(it); continue; }
          const f = await getFile(newFileKey(it.key)).catch(() => null);
          if (f) { files.current.set(it.key, f); back.push(it); } else lost.push(it.name);
        }
        setItems(back); setMineRoles(s.roles ?? {});
        setBrief(s.brief); if (s.styleId !== undefined) setStyleId(s.styleId); setScript(s.script ?? ""); setSavedPick(s.savedPick ?? null); setOverrides(s.intent ?? (typeof s.keepWhole === "boolean" ? { whole: s.keepWhole } : {}));
        if (lost.length) setNote(t("montage.start.wp1.lostFiles", { list: lost.join(", ") }));
        if (s.jobId) follow(s.jobId);
      } else {
        if (okBiz(pre?.biz)) { setBusiness(pre.biz, false); u.searchParams.delete("biz"); window.history.replaceState(window.history.state, "", u.toString()); }
        else try { const last = localStorage.getItem(LAST_BIZ_KEY); if (okBiz(last) && last !== businesses[0].id) setBusiness(last, false); else setPairRaw(defaultPair(readLangPair(businesses[0].id), brandLang(businesses[0].id))); } catch { /* none */ }
      }
      // a build started on another tab / device, or before the session was lost: follow it
      if (!s?.jobId) void api<{ jobId: string | null }>("/api/video/from-materials?open=1").then((r) => { if (r.jobId) follow(r.jobId); }).catch(() => undefined);
      setRestored(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  // ---- keep everything for a reload / «назад» (after the restore, so the empty first render does not wipe it)
  useEffect(() => {
    if (!restored) return;
    saveNewVideo(store(), { business, items, main, brief, styleId, script, jobId, savedPick, intent: overrides, roles: mineRoles });
  }, [restored, business, items, main, brief, styleId, script, jobId, savedPick, overrides, mineRoles]);

  // ---- the text read by the AI after a short pause (the phrases already show their reading); a failure keeps the phrases
  useEffect(() => {
    const text = brief.trim();
    if (text.length < 3) return;
    let live = true;
    const timer = setTimeout(() => {
      setReading(true);
      // the picked clips go along: «за основу второе видео» / a file name / «ролик с камнями» is mapped to them
      const clips = items.map((i) => { const h = i.kind === "material" ? listening.heard[i.materialId] : null; return { name: i.name, sec: i.duration, quote: h?.state === "speaking" ? h.quote || null : null }; });
      void api<{ signals: IntentSignals; pick?: ClipPick }>("/api/video/intent", { method: "POST", body: { business, text, clips } })
        .then((r) => { if (live) setAiRead({ for: text, signals: r.signals, pick: r.pick }); }, () => undefined)
        .finally(() => { if (live) setReading(false); });
    }, 900);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked again when the text or the clips change, not on every hearing
  }, [brief, business, names.join("|")]);
  // languages the text names («титры LV», «речь на русском») go to the pair the person sees (they can change it there)
  useEffect(() => {
    const c = signals.captionLang, sp = signals.speechLang;
    if (!c && !sp) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the pair follows the text once per change of what the text says
    setPairRaw((p) => ({ speech: sp ?? p.speech, captions: c ?? p.captions }));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a language the text names is the person's own pick
    if (sp) setSpeechMine(true);
  }, [signals.captionLang, signals.speechLang]);

  // ---- files from this device
  const pick = useCallback(async (list: FileList | File[]) => {
    const chosen = Array.from(list);
    const bad: string[] = [];
    setBusy("read");
    const added: NewItem[] = [];
    try {
      for (const f of chosen) {
        const p = fileProblem({ name: f.name, type: f.type, size: f.size });
        if (p) { bad.push(problemText(p)); continue; }
        let duration: number;
        try { duration = (await probeVideoFile(f)).duration; } catch (e) { bad.push(`«${f.name}»: ${errorMessage(e)}`); continue; }
        const key = fileKey();
        files.current.set(key, f);
        void putFile(newFileKey(key), f).catch(() => false);
        added.push({ key, kind: "file", name: f.name, bytes: f.size, duration });
      }
    } finally { setBusy(""); }
    setItems((xs) => {
      const room = Math.max(0, NEW_VIDEO_LIMITS.maxItems - xs.length);
      if (added.length > room) bad.push(problemText({ code: "too_many" }));
      return [...xs, ...added.slice(0, room)];
    });
    setProblems(bad);
  }, []);
  const remove = (key: string) => { const it = items.find((i) => i.key === key); if (it?.kind === "file") { files.current.delete(key); void deleteFile(newFileKey(key)); } changeItems(items.filter((i) => i.key !== key)); };
  const toggleMaterial = (m: VideoMaterial) => {
    const key = `m-${m.id}`;
    if (items.some((i) => i.key === key || (i.kind === "material" && i.materialId === m.id))) changeItems(items.filter((i) => !(i.key === key || (i.kind === "material" && i.materialId === m.id))));
    // a video whose stored file is lost cannot be added (the picker says «Файл потерян — пришлите заново»)
    else if (!m.lost && items.length < NEW_VIDEO_LIMITS.maxItems) changeItems([...items, matItem(m)]);
  };

  // a video dropped anywhere on the page lands here; a video dropped on the editor of another project arrives through IndexedDB
  useEffect(() => {
    const over = (e: DragEvent) => { if (hasVideo(e.dataTransfer)) { e.preventDefault(); setDrag(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDrag(false); };
    const drop = (e: DragEvent) => { if (e.defaultPrevented || !e.dataTransfer?.files.length) return; e.preventDefault(); setDrag(false); void pick(e.dataTransfer.files); };
    window.addEventListener("dragover", over); window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
  }, [pick]);
  useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.get(DROPPED_PARAM) !== "1") return;
    u.searchParams.delete(DROPPED_PARAM);
    window.history.replaceState(window.history.state, "", u.toString());
    void getFile(DROPPED_FILE_KEY).then((f) => { void deleteFile(DROPPED_FILE_KEY); if (f) void pick([f]); });
  }, [pick]);

  // ---- the server build: followed by its id (survives a reload: the id is in sessionStorage; `?open=1` finds it on another tab)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stageAt = useRef<{ stage: string; at: number }>({ stage: "", at: 0 });
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  const stageText = (stage: string) => {
    switch (stage) {
      case "speech": return t("montage.start.wp1.stage.speech");
      case "choose": return t("montage.start.wp1.stage.choose");
      case "render": return t("montage.start.wp1.stage.render");
      case "save": return t("montage.start.wp1.stage.save");
      case "plaques": return t("montage.start.wp1.stage.plaques");
      default: return t("montage.start.wp1.stage.prepare");
    }
  };
  const stageLabel = (stage: string, n?: string) => `${stageText(stage)}${n ? ` · ${n}` : ""}`;
  function finish() {
    // the reel is a project now: the screen starts clean next time (the pair of languages stays remembered per business)
    for (const it of items) if (it.kind === "file") void deleteFile(newFileKey(it.key));
    clearNewVideo(store(), business);
  }
  function follow(id: string, captionsOnly = false) {
    setJobId(id);
    setRun({ step: "server", pct: 0, label: stageLabel("prepare"), closable: true });
    // «Только титры» on the server: its own percent ranges (no AI step) and the editor opens on «Титры» (also when followed after a reload)
    let capOnly = captionsOnly;
    if (timer.current) clearInterval(timer.current);
    let misses = 0;
    let opened = false;
    const tick = async () => {
      if (opened) return;
      try {
        const st = await api<Job>(`/api/video/from-materials?job=${id}`);
        misses = 0;
        if (st.status === "running") {
          if (st.captionsOnly) capOnly = true;
          if (stageAt.current.stage !== st.stage) stageAt.current = { stage: st.stage, at: Date.now() };
          const inStage = (Date.now() - stageAt.current.at) / 1000;
          // a long step says how long it already runs (the speech of a 10-min main video on the server takes minutes)
          const mins = Math.floor(inStage / 60);
          setRun({ step: "server", pct: serverPercent(st.stage, st.note, inStage, st.progress, capOnly), label: `${stageLabel(st.stage, st.note)}${mins >= 1 ? ` · ${t("montage.start.wp1.minutes", { n: mins })}` : ""}`, closable: true });
          return;
        }
        if (st.status === "done") {
          // the editor opens only on the build's final version (its words saved): never on a version a browser would have to recognise
          const cur = await api<{ project: { currentVersion: number } }>(`/api/video/projects/${st.result.projectId}`).then((r) => r.project.currentVersion, () => null);
          const ready = openWhenFinished(st, cur);
          // the words are in the project already: the editor shows them on «Титры» (no pair in the link — nothing is recognised again)
          const url = ready && (capOnly || st.result.captionsOnly) ? captionsOnlyHref(ready) : ready;
          if (!url || opened) { if (!url) setRun({ step: "server", pct: 99, label: stageLabel("save"), closable: true }); return; }
          opened = true;
          if (timer.current) { clearInterval(timer.current); timer.current = null; }
          setJobId(null);
          // no captions (owner 10.12: never a silent «готово» with zero captions): the screen says why, the person opens the reel
          const sp = st.result.speech;
          if (sp === "no_speech" || sp === "failed") {
            setRun(null); setBusy(""); finish();
            setDone({ url, title: st.result.title, speech: sp, inserts: st.result.inserts ?? 0 });
            return;
          }
          setRun({ step: "server", pct: 100, label: t("montage.start.wp1.opening"), closable: true }); finish(); router.push(url);
          return;
        }
        if (timer.current) { clearInterval(timer.current); timer.current = null; }
        setJobId(null);
        if (st.status === "error") { setRun({ step: "error", pct: 0, label: "", closable: true, message: st.message }); setBusy(""); }
      } catch (e) {
        // a short server restart is not a failure: keep asking for ~2 minutes; a job the server no longer knows is lost
        const lost = e instanceof ApiError && e.status === 404;
        if (!lost && ++misses <= 40) return;
        if (timer.current) { clearInterval(timer.current); timer.current = null; }
        setJobId(null); setBusy("");
        setRun({ step: "error", pct: 0, label: "", closable: true, message: lost ? t("montage.start.wp1.jobLost") : errorMessage(e) });
      }
    };
    void tick();
    timer.current = setInterval(() => void tick(), 3000);
  }

  /** «Сделать»: what the line says. Captions only → the main video as is; anything else → one server build with the plaques in it. */
  async function make() {
    if (!mainItem) return;
    if (intent.captionsOnly) { await openMain("captions"); return; }
    await montage();
  }

  async function montage() {
    if (!items.length || !mainItem) return;
    // «без подсъёмов»: only the talking videos go to the build (the others stay on the screen, nothing of them is uploaded)
    const talks = (i: NewItem) => i.key === mainItem.key || roles[i.key] === "speaking";
    const used = intent.broll ? items : items.filter(talks);
    const bad = montageProblems(used);
    if (bad.length) { setProblems(bad.map(problemText)); return; }
    setProblems([]); setNote(""); setDone(null); setBusy("montage");
    try {
      // can the AI answer at all (key, pause, budget)? — before uploading gigabytes
      const ready = await api<{ ok: boolean; reason: string | null }>("/api/video/from-materials?ready=1");
      if (!ready.ok) { setRun({ step: "error", pct: 0, label: "", closable: true, message: ready.reason ?? t("montage.start.wp1.aiOff") }); setBusy(""); return; }
      // a build of this person is already running: show it, upload nothing (one build on the server at a time)
      const open = await api<{ jobId: string | null }>("/api/video/from-materials?open=1").catch(() => ({ jobId: null }));
      if (open.jobId) { setNote(t("montage.start.wp1.alreadyRunning")); setBusy(""); follow(open.jobId); return; }
      // 1. device files → «Материалы» of this business (the server works only with stored videos)
      const list = await uploadDeviceFiles([...items], intent.broll ? undefined : new Set(used.map((i) => i.key)));
      // 2. ONE build on the server: the main video first; every clip is listened to there (the person's taps win), silent ones are b-roll
      const usedKeys = new Set(used.map((i) => i.key));
      const ordered = (montageOrder(list, main) as MaterialItem[]).filter((x) => x.kind === "material" && usedKeys.has(x.key));
      const { jobId: id } = await api<{ jobId: string }>("/api/video/from-materials", { method: "POST", body: {
        business, materialIds: ordered.map((x) => x.materialId), mainId: ordered[0].materialId, roles: allRolesForBuild(ordered, roles),
        language: pair.captions, speechLanguage: pair.speech, ...(speechMine ? {} : { speechLanguageAuto: true }), request, keepWhole: intent.whole, plaques: intent.plaques, captions: intent.captions,
        // owner decision 3cc234a (unchanged): the montage sends the consent as before
        aiConsent: true, speechConsent: true,
      } });
      saveLangPair(business, pair);
      follow(id);
    } catch (e) {
      setRun({ step: "error", pct: 0, label: "", closable: true, message: `${errorMessage(e)} ${t("montage.start.wp1.retryKept")}` });
      setBusy("");
    }
  }

  /**
   * Device files → «Материалы» of this business (the server works only with stored videos); each becomes a material at once, so a reload
   * in the middle never uploads it twice. `only`: the keys to upload (the rest stay as they are).
   */
  async function uploadDeviceFiles(start: NewItem[], only?: ReadonlySet<string>): Promise<NewItem[]> {
    let list = start;
    const ups = list.filter((i) => i.kind === "file" && (!only || only.has(i.key)));
    if (!ups.length) return list;
    const { uploadFile } = await import("@/components/marketing/pool-uploader");
    for (const [k, it] of ups.entries()) {
      const f = files.current.get(it.key);
      if (!f) throw new Error(t("montage.start.wp1.lostFiles", { list: it.name }));
      const label = t("montage.start.wp1.uploading", { i: k + 1, n: ups.length });
      setRun({ step: "upload", pct: uploadPercent(ups.map((x) => x.bytes), k, 0), label, closable: false });
      const u = await uploadFile(f, business, (pct) => setRun({ step: "upload", pct: uploadPercent(ups.map((x) => x.bytes), k, pct), label, closable: false }));
      if (!u.assetId || (u.kind && u.kind !== "video")) throw new Error(t("montage.start.wp1.notStored", { name: it.name }));
      const done: MaterialItem = { key: it.key, kind: "material", materialId: u.materialId, assetId: u.assetId, name: it.name, bytes: it.bytes, duration: it.duration, business };
      list = list.map((x) => (x.key === it.key ? done : x));
      files.current.delete(it.key); void deleteFile(newFileKey(it.key));
      setItems(list);
    }
    return list;
  }

  /**
   * «Только титры» of a video too big for the browser (> 300 MB, up to 10 min): the SAME button, run on the server — the main video whole,
   * only its captions (no AI director, no b-roll, no cuts), the draft from its 1080×1920 proxy; the montage's progress; then the editor on
   * «Титры» with the words. A device file is uploaded to «Материалы» first (as «Смонтировать» does).
   */
  async function captionsOnServer() {
    if (!mainItem) return;
    setProblems([]); setNote(""); setDone(null); setBusy("captions");
    try {
      // a build of this person is already running: show it, upload nothing (one build on the server at a time)
      const open = await api<{ jobId: string | null }>("/api/video/from-materials?open=1").catch(() => ({ jobId: null }));
      if (open.jobId) { setNote(t("montage.start.wp1.alreadyRunning")); setBusy(""); follow(open.jobId); return; }
      const list = await uploadDeviceFiles([...items], new Set([mainItem.key]));
      const m = list.find((x) => x.key === mainItem.key);
      if (!m || m.kind !== "material") throw new Error(t("montage.start.wp1.notStored", { name: mainItem.name }));
      const { jobId: id } = await api<{ jobId: string }>("/api/video/from-materials", { method: "POST", body: {
        business, materialIds: [m.materialId], mainId: m.materialId, language: pair.captions, speechLanguage: pair.speech, ...(speechMine ? {} : { speechLanguageAuto: true }), keepWhole: true, captionsOnly: true,
        // owner decision 3cc234a (unchanged): the consent as the montage sends it (no frame goes to the AI on this path)
        aiConsent: true, speechConsent: true,
      } });
      saveLangPair(business, pair);
      follow(id, true);
    } catch (e) {
      setRun({ step: "error", pct: 0, label: "", closable: true, message: `${errorMessage(e)} ${t("montage.start.wp1.retryKept")}` });
      setBusy("");
    }
  }

  /** «Только титры» / «Вручную»: the MAIN video as is in the editor (no AI, nothing cut); b-roll is not used. */
  async function openMain(mode: "captions" | "manual") {
    if (!mainItem) return;
    // one button for any size (owner 12.12): too big for the browser → the same captions on the server; over 10 min → said in words
    const where = captionsRoute(mainItem);
    if (where === "too_long") { setProblems([t("montage.whole.tooLong", { name: mainItem.name, min: VIDEO_LIMITS.maxWholeSeconds / 60 })]); return; }
    if (where === "server") { await captionsOnServer(); return; }
    setBusy(mode); setProblems([]);
    try {
      if (mainItem.kind === "material") {
        const r = await api<{ id: string; url: string }>("/api/video/projects", { method: "POST", body: { business, fromAsset: mainItem.assetId, language: pair.speech, captionsOnly: true } });
        saveLangPair(business, pair); finish();
        router.push(mode === "captions" ? captionsOnlyHref(r.url, pair) : r.url);
        return;
      }
      const f = files.current.get(mainItem.key);
      if (!f) throw new Error(t("montage.start.wp1.lostFiles", { list: mainItem.name }));
      const d = defaults[business];
      const picked = saved.find((x) => x.business === business && x.name === savedPick) ?? null;
      const style = d?.style && picked ? applySavedStyle(d.style as MontageStyle, picked) : d?.style;
      const duration = mainItem.duration ?? 0;
      const base = { speechLanguage: pair.speech, speechLanguageConfirmed: true, duration, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style, frame: d?.frame ?? { format: "source", fit: "cover", pan: 0.5 }, ...startMusicDoc(d) };
      // the text that is said (scenario or a transcript file) becomes the captions; recognition later only times it (SA alignScript)
      const said = (transcript?.text || script).trim();
      const words = said && d?.style ? wordsFromPaste(said, duration) : [];
      const doc = words.length ? { ...base, ...withWords({ ...(base as unknown as MontageProject) }, words, pair.speech) } : base;
      const r = await api<{ id: string }>("/api/video/projects", { method: "POST", body: { business, title: f.name.replace(/\.[^.]+$/, ""), source: { name: f.name, bytes: f.size, durationSec: duration }, language: pair.speech, doc } });
      await putFile(sourceKey(r.id), f);
      saveLangPair(business, pair); finish();
      router.push(mode === "captions" ? captionsOnlyHref(`/content/video/${r.id}`, pair) : `/content/video/${r.id}`);
    } catch (e) { setProblems([errorMessage(e)]); setBusy(""); }
  }

  const running = !!busy || run?.step === "upload" || run?.step === "server";
  const style = (b: BizId) => defaults[b]?.style as { palette?: Palette; fontFamily?: string } | undefined;
  const mine = saved.filter((x) => x.business === business);
  const mainUrl = useMemo(() => (mainItem?.kind === "file" && files.current.get(mainItem.key) ? URL.createObjectURL(files.current.get(mainItem.key)!) : null), [mainItem]);
  useEffect(() => () => { if (mainUrl) URL.revokeObjectURL(mainUrl); }, [mainUrl]);
  const pickedMaterialIds = items.filter((i): i is MaterialItem => i.kind === "material").map((i) => i.materialId);
  const lostIds = useMemo(() => new Set(materials.filter((m) => m.lost).map((m) => m.id)), [materials]);
  const itemPreviewOf = (it: MaterialItem): PreviewItem => {
    const m = materials.find((x) => x.id === it.materialId);
    return m ? materialPreviewItem(m) : { key: it.materialId, kind: "video", name: it.name, poster: `/api/pool/${it.assetId}/thumb`, src: `/api/pool/${it.assetId}/original`, infoId: it.materialId, durationSec: it.duration, bytes: it.bytes };
  };
  const full = items.length >= NEW_VIDEO_LIMITS.maxItems;
  const bizName = businesses.find((b) => b.id === business)?.name ?? business;
  const partText = (x: IntentPart) => {
    switch (x.id) {
      case "whole": return x.on ? t("montage.intent.whole") : t("montage.intent.cut");
      case "plaques": return x.on ? t("montage.intent.plaques", { brand: bizName }) : t("montage.intent.noPlaques");
      case "captions": return x.on ? t("montage.intent.captions", { lang: (x.lang ?? pair.captions).toUpperCase() }) : t("montage.intent.noCaptions");
      default: return x.on ? t("montage.intent.broll", { n: x.n ?? 0 }) : t("montage.intent.noBroll");
    }
  };
  /** one tap changes one part: whole ↔ cut, plaques on/off, b-roll on/off; captions: back on, else the next language */
  const tapPart = (x: IntentPart) => {
    if (x.id === "captions") {
      if (!x.on) { setOverrides((o) => ({ ...o, captions: true })); return; }
      const order = ["lv", "ru", "en"] as const;
      setPair({ ...pair, captions: order[(order.indexOf(pair.captions) + 1) % order.length] });
      return;
    }
    // «целиком / нарезка» remembers for how many clips it was tapped (a one-video tap never makes a list of several whole)
    setOverrides((o) => ({ ...o, [x.id]: !x.on, ...(x.id === "whole" ? { wholeAt: o.wholeAt === 0 ? 0 : items.length } : {}) }));
  };
  const why = [intent.captionsOnly ? t("montage.intent.why.captionsOnly") : intent.wholeWhy === "text" ? t("montage.intent.why.text") : intent.wholeWhy === "additions" ? t("montage.intent.why.additions")
    : intent.wholeWhy === "long" ? t("montage.intent.why.long") : intent.wholeWhy === "cut" ? t("montage.intent.why.cut") : intent.wholeWhy === "several" ? t("montage.intent.why.several") : "",
    // several clips kept whole: what happens to each (talking ones one after another with their sound and captions, the others over them)
    !intent.captionsOnly && intent.whole && items.length > 1 ? t("montage.intent.why.wholeSeveral") : ""].filter(Boolean).join(" ");
  const needText = !intent.captionsOnly && request.trim().length < 3;

  return (
    <section ref={section} className="scroll-mt-4 space-y-3" aria-label={t("montage.start.aria")} data-testid="montage-start" id="montage-start">
      {/* old links (Студия) end with #from-materials: the same flow */}
      <span id="from-materials" className="block scroll-mt-4" aria-hidden="true" />
      <label
        className={clsx("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 px-4 text-center transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink",
          items.length ? "min-h-[88px] py-4" : "min-h-[180px] py-8",
          drag ? "border-dashed border-primary bg-primary/5" : "border-dashed border-line bg-white hover:border-primary")}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) void pick(e.dataTransfer.files); }} data-testid="start-drop">
        <input ref={input} type="file" accept="video/*" multiple className="sr-only" data-testid="video-input" aria-label={t("montage.start.fileAria")} disabled={running}
          onChange={(e) => { const l = e.target.files; if (l?.length) void pick(l); e.target.value = ""; }} />
        <Icon name="reel" className={clsx("text-muted", items.length ? "h-6 w-6" : "h-9 w-9")} />
        <b className={items.length ? "text-base" : "text-xl"}>{busy === "read" ? t("montage.start.reading") : items.length ? t("montage.start.wp1.addMore") : t("montage.start.dropBig")}</b>
        {!items.length && <span className="text-sm text-muted">{t("montage.start.wp1.dropHint")}</span>}
      </label>
      {materials.length > 0 && (
        <div>
          <button type="button" className="btn-ghost min-h-[44px] w-full sm:w-auto" aria-expanded={showMat} onClick={() => setShowMat((v) => !v)} disabled={running} data-testid="start-from-materials">
            <Icon name="grid" className="h-4 w-4" />{showMat ? t("montage.start.wp1.matHide") : t("montage.start.wp1.matShow")}
          </button>
          {showMat && <div className="card mt-2 p-3"><MaterialPicker materials={materials} business={business} pickedIds={pickedMaterialIds} onToggle={toggleMaterial} full={full} disabled={running}
            onDone={() => { setShowMat(false); requestAnimationFrame(() => section.current?.querySelector<HTMLElement>('[data-testid="start-actions"]')?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })); }} /></div>}
        </div>
      )}
      {itemPreview && <MediaPreview items={itemPreview.items} at={itemPreview.at} onAt={(i) => setItemPreview(i == null ? null : { ...itemPreview, at: i })} pickedCount={items.length}
        picked={(p) => pickedMaterialIds.includes(p.key)} blocked={(p) => (pickedMaterialIds.includes(p.key) || !full ? null : t("montage.start.wp1.matFull"))}
        onToggle={(p) => { const m = materials.find((x) => x.id === p.key); if (m && !running) toggleMaterial(m); else if (!m && !running) changeItems(items.filter((i) => !(i.kind === "material" && i.materialId === p.key))); }} />}
      {problems.length > 0 && <ul role="alert" className="space-y-1 text-sm text-bad-text" data-testid="video-problems">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      {note && <p className="text-sm text-muted" role="status" data-testid="start-note">{note}</p>}

      {items.length > 0 && (
        <div className="space-y-3" data-testid="start-actions">
          <div className="card p-0">
            <p className="px-3 pt-3 text-sm text-muted" data-testid="start-main-hint">{others.length ? t("montage.roles.hint") : t("montage.start.wp1.mainHintOne")}</p>
            <ul className="divide-y divide-line" aria-label={t("montage.roles.aria")} data-testid="start-items">
              {items.map((it) => {
                const isMain = it.key === main;
                const role = roles[it.key] ?? "broll";
                return (
                  <li key={it.key} className="flex items-center gap-2 px-3 py-2 sm:gap-3" data-testid={isMain ? "start-item-main" : role === "speaking" ? "start-item-talks" : "start-item-broll"} data-role={role}>
                    {it.kind === "material"
                      ? <button type="button" className="shrink-0 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" aria-label={t("montage.preview.open", { name: it.name })} data-testid="start-item-preview"
                        onClick={() => { const mats = items.filter((i): i is MaterialItem => i.kind === "material"); setItemPreview({ items: mats.map(itemPreviewOf), at: mats.indexOf(it) }); }}>
                        <MediaThumb poster={`/api/pool/${it.assetId}/thumb`} video={lostIds.has(it.materialId) ? null : `/api/pool/${it.assetId}/original`} className="h-12 w-9 rounded" />
                      </button>
                      : <span className="flex h-12 w-9 shrink-0 items-center justify-center rounded bg-stone"><Icon name="reel" className="h-4 w-4 text-muted" /></span>}
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block truncate font-medium" translate="no">{it.name}</span>
                      {it.kind === "material" && lostIds.has(it.materialId)
                        // picked before its file was found lost (a restored choice): said so — remove it or send the file to the bot again
                        ? <span className="block text-xs font-semibold text-bad-text" data-testid="start-item-lost">{t("montage.lost.badge")}</span>
                        : <span className="block text-xs text-muted">{durText(it.duration)} · {sizeText(it.bytes)} · {it.kind === "material" ? t("montage.start.wp1.fromMat") : t("montage.start.wp1.fromDevice")}</span>}
                      {items.length > 1 && <ClipHint heard={heardOf(it)} role={role} disabled={running} onMakeMain={() => flip(it)} />}
                    </span>
                    {/* «целиком» only says that this clip is not cut; what it gives (speech / only the picture) is the role next to it, in every mode */}
                    {intent.whole && (items.length === 1 || role === "speaking") && <span className="chip shrink-0 border border-line bg-white px-2 text-micro text-muted" data-testid="start-item-whole">{t("montage.roles.wholeMark")}</span>}
                    {items.length > 1
                      ? <ClipToggle name={it.name} role={role} onlyMain={role === "speaking" && keys.filter((k) => roles[k] === "speaking").length === 1}
                        disabled={running} onTap={() => flip(it)} testId={isMain ? "start-main-badge" : "start-role"} />
                      : <span className="chip shrink-0 bg-ink text-white" data-testid="start-main-badge">{t("montage.start.wp1.main")}</span>}
                    <button type="button" className="btn-quiet min-h-[36px] shrink-0 !px-2" disabled={running} onClick={() => remove(it.key)} aria-label={t("montage.start.wp1.removeOne", { name: it.name })} data-testid="start-item-remove"><Icon name="x" className="h-4 w-4" /></button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            {businesses.length > 1 && (
              <div className="inline-flex overflow-hidden rounded-full border border-line" role="radiogroup" aria-label={t("montage.start.bizAria")} data-testid="start-biz">
                {businesses.map((b) => <button key={b.id} type="button" role="radio" aria-checked={business === b.id} disabled={running} onClick={() => setBusiness(b.id)} data-testid={`start-biz-${b.id}`}
                  className={clsx("min-h-[36px] px-3 font-semibold", business === b.id ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone")}>{b.name}</button>)}
              </div>
            )}
            {businesses.length === 1 && <span className="chip bg-stone text-ink" data-testid="start-biz-one">{businesses[0].name}</span>}
          </div>
          <LangPairPicker value={pair} onChange={setPair} disabled={running} />

          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("montage.start.wp1.styleAria")} data-testid="start-styles">
            {MONTAGE_PRESETS.map((pr) => (
              <button key={pr.id} type="button" disabled={running} aria-pressed={styleId === pr.id} onClick={() => setStyleId(styleId === pr.id ? null : pr.id)} data-testid={`start-style-chip-${pr.id}`}
                className={clsx("chip min-h-[36px] border px-3 text-sm", styleId === pr.id ? "border-primary bg-primary/10 text-ink" : "border-line bg-white hover:bg-stone-2")}>{pr.label}</button>
            ))}
          </div>
          <p className="text-xs text-muted" data-testid="start-style-line">{t("montage.start.styleLine", { label: defaults[business]?.label ?? "" })}{" "}
            <button type="button" className="font-semibold text-primary underline" onClick={() => card.show(business)} aria-expanded={card.open} data-testid="start-style-open">{t("montage.start.styleOpen")}</button></p>
          {card.element}
          <label className="block"><span className="label">{t("montage.start.wp1.brief")}</span>
            <textarea className="input min-h-[64px]" rows={2} maxLength={1500} value={brief} disabled={running} onChange={(e) => setBrief(e.target.value)} placeholder={t("montage.start.wp1.briefPlaceholder")} data-testid="start-brief" /></label>

          <div className="space-y-2 rounded-xl border border-line bg-white p-3" data-testid="start-intent" data-whole={intent.whole ? "" : undefined} data-plaques={intent.plaques ? "" : undefined} data-captions-only={intent.captionsOnly ? "" : undefined}>
            <ul className="flex flex-wrap items-center gap-1.5" aria-label={t("montage.intent.aria")}>
              {intentParts(intent, broll.length).map((x, k) => (
                <li key={x.id} className="flex items-center gap-1.5">
                  {k > 0 && <span aria-hidden="true" className="text-muted">·</span>}
                  <button type="button" disabled={running} onClick={() => tapPart(x)} aria-label={t("montage.intent.tapAria", { what: partText(x) })} data-testid={`start-intent-${x.id}`} data-on={x.on ? "" : undefined}
                    className={clsx("chip min-h-[36px] border px-3 text-sm font-semibold", intentChipClass(x))}>{partText(x)}</button>
                </li>
              ))}
            </ul>
            {items.length > 1 && <p className="text-sm" role="status" data-testid="start-understood">{understoodText(items.map((i) => ({ name: i.name, role: roles[i.key] ?? "broll", base: i.key === baseKey })), textPick.moments)}</p>}
            <p className="text-xs text-muted" role="status" data-testid="start-intent-why">{reading ? t("montage.intent.reading") : [why, t("montage.intent.tap")].filter(Boolean).join(" ")}</p>
          </div>
          <button ref={montageBtn} type="button" className="btn-primary min-h-[64px] w-full text-lg" disabled={running || needText} onClick={() => void make()} data-testid="start-create">
            {busy === "montage" ? t("montage.start.wp1.starting") : busy === "captions" ? t("montage.start.creating") : t("montage.intent.make")}</button>
          <p className="text-xs text-muted" data-testid="start-make-hint">{needText ? t("montage.start.wp1.needText") : intent.captionsOnly ? t("montage.start.wp1.captionsHint") : t("montage.intent.makeHint")}</p>

          {done && (
            <div className="space-y-2 rounded-xl bg-stone p-3 text-sm" role="alert" data-testid="start-done" data-speech={done.speech}>
              <p className="font-semibold">{t("montage.start.wp1.doneTitle", { title: done.title })}</p>
              <p>{done.speech === "no_speech" ? t("montage.build.noSpeech") : t("montage.build.speechFailed")}</p>
              {done.inserts > 0 && <p className="text-xs text-muted">{t("montage.start.wp1.doneBroll", { n: done.inserts })}</p>}
              <button type="button" className="btn-primary min-h-[44px]" onClick={() => router.push(done.url)} data-testid="start-done-open">{t("montage.start.wp1.openResult")}</button>
            </div>
          )}
          {run && (
            <div className={clsx("rounded-xl p-3 text-sm", run.step === "error" ? "bg-bad/10" : "bg-stone")} role={run.step === "error" ? "alert" : "status"} data-testid="start-progress" data-step={run.step}>
              {run.step === "error"
                ? <><p className="font-semibold text-bad-text">{t("montage.start.wp1.failed")}</p><p className="mt-1">{run.message}</p></>
                : <>
                  <div className="flex items-center justify-between gap-2 font-semibold"><span className="min-w-0 break-words">{run.label}</span><span className="shrink-0">{run.pct}%</span></div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-white" aria-hidden="true"><div className="h-full bg-primary transition-[width]" style={{ width: `${run.pct}%` }} /></div>
                  <p className="mt-2 text-xs text-muted">{run.closable ? t("montage.start.wp1.canClose") : t("montage.start.wp1.keepTab")}</p>
                </>}
            </div>
          )}
        </div>
      )}
      {!items.length && <span className="sr-only" data-testid="need-video-reason">{t("montage.start.needVideo")}</span>}

      <details className="card p-0" data-testid="start-more">
        <summary className="cursor-pointer p-3 text-sm font-semibold text-muted">{t("montage.start.more")}</summary>
        <div className="space-y-4 p-3 pt-0">
          {mainUrl && <video src={mainUrl} controls playsInline preload="metadata" className="block max-h-[52vh] w-full rounded-xl bg-ink object-contain" aria-label={t("montage.start.previewAria")} data-testid="start-preview" />}
          <div>
            <h3 className="mb-2 text-sm font-semibold">{businesses.length > 1 ? t("montage.start.pickStyle") : t("montage.start.style")}</h3>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("montage.start.style")}>
              {businesses.map((b) => {
                const st = style(b.id), on = business === b.id;
                return (
                  <div key={b.id} className={clsx("flex flex-col rounded-xl border", on ? "border-ink ring-2 ring-ink" : "border-line")}>
                    <button type="button" role="radio" aria-checked={on} data-testid={`start-style-${b.id}`} disabled={running}
                      className="flex min-h-[48px] w-full items-center gap-2 rounded-t-xl p-3 text-left hover:bg-stone" onClick={() => setBusiness(b.id)}>
                      <b className="flex-1">{b.name}</b>
                      {on && <Icon name="check" className="h-4 w-4" />}
                    </button>
                    {/* the style itself is its own tap: it opens the card (what is inside, change it); picking the business stays above */}
                    <button type="button" data-testid={`start-style-open-${b.id}`} onClick={() => card.show(b.id, "grid")} aria-expanded={card.biz === b.id}
                      className="flex min-h-[48px] w-full flex-col items-start gap-1 rounded-b-xl border-t border-line p-3 text-left hover:bg-stone" aria-label={t("montage.start.styleOpenAria", { name: b.name })}>
                      <span className="flex w-full items-center gap-2">
                        {st?.palette && <span className="flex gap-1" aria-hidden="true">{[st.palette.dark, st.palette.accent, st.palette.light].map((c, k) => <i key={k} className="h-5 w-5 rounded-md border border-line" style={{ background: c }} />)}</span>}
                        <span className="min-w-0 flex-1 truncate text-xs text-muted">{[defaults[b.id]?.label, st?.fontFamily ? firstFamily(st.fontFamily) : ""].filter(Boolean).join(" · ")}</span>
                        <span className="shrink-0 text-xs font-semibold text-primary">{t("montage.start.styleOpen")}</span>
                      </span>
                    </button>
                    {card.biz === b.id && card.at("grid") && <div className="p-2">{card.at("grid")}</div>}
                  </div>
                );
              })}
            </div>
          </div>
          {mine.length > 0 && (
            <div className="space-y-1.5 text-sm" data-testid="start-saved-styles">
              <span className="text-muted">{t("montage.start.mine")}</span>
              <ul className="flex flex-wrap gap-2">
                {mine.map((x) => (
                  <li key={x.name} className="inline-flex items-center overflow-hidden rounded-full border border-line bg-white">
                    {renaming === x.name ? (
                      <form className="flex items-center gap-1 px-2" onSubmit={(e) => { e.preventDefault(); const r = renameSavedStyle(x.business, x.name, renameTo); if (!r) { setRenameErr(t("montage.start.mineRenameTaken")); return; } setSaved(r); if (savedPick === x.name) setSavedPick(renameTo.trim().slice(0, 60)); setRenaming(null); setRenameErr(""); }}>
                        <input className="input !h-9 !w-40" value={renameTo} maxLength={60} autoFocus aria-label={t("montage.start.mineRenameAria", { name: x.name })} onChange={(e) => setRenameTo(e.target.value)} data-testid="start-saved-rename-input" />
                        <button type="submit" className="btn-quiet min-h-[36px] !px-2" data-testid="start-saved-rename-ok">{t("montage.start.mineRenameOk")}</button>
                        <button type="button" className="btn-quiet min-h-[36px] !px-2" onClick={() => { setRenaming(null); setRenameErr(""); }}>{t("montage.start.mineCancel")}</button>
                      </form>
                    ) : (
                      <>
                        <button type="button" aria-pressed={savedPick === x.name} onClick={() => setSavedPick(savedPick === x.name ? null : x.name)}
                          className={clsx("chip-btn inline-flex min-h-[36px] items-center gap-2 px-3 font-semibold", savedPick === x.name ? "bg-ink text-white" : "hover:bg-stone")}>
                          <i className="h-3 w-3 rounded-full border border-line" style={{ background: x.accent }} aria-hidden="true" />{x.name}</button>
                        <button type="button" className="min-h-[36px] px-2 text-muted hover:text-ink" onClick={() => { setRenaming(x.name); setRenameTo(x.name); setRenameErr(""); }} aria-label={t("montage.start.mineRenameAria", { name: x.name })} data-testid="start-saved-rename">{t("montage.start.mineRename")}</button>
                        <button type="button" className="min-h-[36px] px-2 text-muted hover:text-bad-text" onClick={() => { setSaved(deleteSavedStyle(x.business, x.name)); if (savedPick === x.name) setSavedPick(null); }} aria-label={t("montage.start.mineDeleteAria", { name: x.name })} data-testid="start-saved-delete"><Icon name="x" className="h-4 w-4" /></button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {renameErr && <p role="alert" className="text-xs text-bad-text">{renameErr}</p>}
            </div>
          )}
          {mainItem?.kind !== "material" && (<>
            <label className="block"><span className="label">{t("montage.start.script")} — {t("montage.start.scriptLabel")}</span>
              <textarea className="input" rows={4} value={script} onChange={(e) => setScript(e.target.value)} data-testid="start-script" /></label>
            <div className="space-y-1 text-sm">
              <span className="font-semibold">{t("montage.start.advanced")}: {t("montage.start.transcriptFile")}</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-ghost" onClick={() => transcriptInput.current?.click()}>{t("montage.start.choose")}</button>
                <span className="text-muted">{transcript ? transcript.name : t("montage.start.transcriptHint")}</span>
                {transcript && <button type="button" className="btn-quiet" onClick={() => setTranscript(null)}>{t("montage.start.remove")}</button>}
              </div>
              <input ref={transcriptInput} type="file" hidden accept=".srt,.vtt,.json,.txt,text/vtt,application/x-subrip,application/json,text/plain" aria-label={t("montage.start.transcriptFile")}
                onChange={async (e) => { const tf = e.target.files?.[0]; e.target.value = ""; if (tf) setTranscript({ name: tf.name, text: (await tf.text()).slice(0, 200_000) }); }} />
            </div>
            <p className="text-xs text-muted">{t("montage.start.wp1.scriptOnlyMain")}</p>
          </>)}
          {mainItem?.kind === "material" && <p className="text-xs text-muted" data-testid="start-script-why">{t("montage.start.scriptWhyHidden")}</p>}
          <button type="button" className="btn-ghost min-h-[44px]" disabled={running} onClick={() => void openMain("manual")} data-testid="start-manual">{busy === "manual" ? t("montage.start.creating") : t("montage.start.manual")}</button>
        </div>
      </details>
    </section>
  );
}
