"use client";
/**
 * New montage — the simplest path first (owner 08.12: «открыть редактор, закинуть файл, нажать кнопку про титры»):
 *   1. ONE big drop zone at the very top (the whole page accepts a dropped video too);
 *   2. once a file is in: TWO big buttons — «Сделать титры» (primary: no AI, the editor opens with `?captions=1`, gets the words on
 *      our server and builds the brand captions by itself) and «Смонтировать с ИИ» (the automatic montage starts when the editor opens);
 *   3. the business comes from the header scope (on «Все»: a small HomeStory/Polar pill, last used preselected);
 *   4. right above the buttons, before the first press: «Язык видео» (what is SPOKEN — recognition runs in it) and «Язык титров» (another
 *      one = the captions are translated right after the recognition). Owner 08.12: a Russian HomeStory video was recognised as Latvian
 *      (the brand default) and gave garbage. The pair is remembered per business (last choice → brand default; captions = the speech).
 * Everything else (preview, brand style cards and «Мои», brief, scenario, ready transcript, «Вручную») lives under «Ещё настройки»
 * BELOW the buttons — never between the file and the button. Up to 3 files at once (each its own project). Nothing is uploaded here.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { checkSources } from "@/lib/video-editor/limits";
import { probeVideoFile } from "@/lib/video-editor/client/media";
import { deleteFile, getFile, putFile, sourceKey } from "@/lib/video-editor/client/idb";
import { wordsFromPaste } from "@/lib/video-editor/transcript";
import { withWords } from "@/lib/video-editor/engine";
import type { MontageProject, Palette } from "@/lib/montage/types";
import { Icon } from "@/components/ui";
import { applySavedStyle, readSavedStyles, type SavedStyle } from "@/lib/video-editor/saved-styles";
import type { MontageStyle } from "@/lib/montage/types";
import { t } from "@/i18n";
import { captionsOnlyHref, DROPPED_FILE_KEY, DROPPED_PARAM } from "@/lib/video-editor/speech-source";
import { defaultPair, readLangPair, saveLangPair, type LangPair } from "@/lib/video-editor/caption-langs";
import { LangPairPicker } from "./lang-pair";

type Lang = "lv" | "ru" | "en";
/** «Смонтировать с ИИ» (AI montage), «Сделать титры» (no AI: words → brand captions), «Вручную» (the editor, nothing runs) */
type Mode = "auto" | "captions" | "manual";
type Biz = { id: "polar" | "homestory"; name: string };
/** Per business: the brand style pack's montage style, output frame and music settings (`projectDefaults`). */
type Defaults = { style: unknown; frame: { format: string; fit: string; pan: number }; music: Record<string, unknown>; defaultTrack?: { id: string; name: string } | null; label?: string };
type Props = {
  businesses: Biz[]; defaults: Record<string, Defaults>; languages?: Record<string, Lang>; limits: { files: number; mb: number; seconds: number };
  /** files already read (a render test; the editor's drop hand-off goes through IndexedDB instead) */
  initial?: { files: File[]; metas: Array<{ duration: number }> };
};

/** The default track of the business (library) goes into a new project's music settings; nothing when none is set. */
function startMusicDoc(d?: Defaults) {
  return d?.defaultTrack ? { music: { name: d.defaultTrack.name.slice(0, 200), trackId: d.defaultTrack.id, ...d.music } } : {};
}
const firstFamily = (stack: string) => stack.split(",")[0]?.replace(/["']/g, "").trim() ?? "";
/** the business picked last on this browser (used when the header scope is «Все») */
const LAST_BIZ_KEY = "gp-video-last-biz";
const hasVideo = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes("Files");

export function VideoStart({ businesses, defaults, languages, limits, initial }: Props) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const transcriptInput = useRef<HTMLInputElement>(null);
  const [business, setBusinessRaw] = useState<Biz["id"]>(businesses[0].id);
  // «Язык видео» / «Язык титров»: the last pair of this business (this browser), else the brand's language for both
  const [pair, setPairRaw] = useState<LangPair>(() => defaultPair(null, languages?.[businesses[0].id] ?? "ru"));
  const [langTouched, setLangTouched] = useState(false);
  const setPair = (p: LangPair) => { setLangTouched(true); setPairRaw(p); saveLangPair(business, p); };
  const lang = pair.speech;
  const [files, setFiles] = useState<File[]>(initial?.files ?? []);
  const [metas, setMetas] = useState<Array<{ duration: number }>>(initial?.metas ?? []);
  const [url, setUrl] = useState<string | null>(null);
  const [brief, setBrief] = useState("");
  const [script, setScript] = useState("");
  const [transcript, setTranscript] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState<"" | "read" | Mode>("");
  const [problems, setProblems] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  // SA «Мои»: styles saved in the editor (accent, look, grouping) for this business; one may be picked for the new project
  const [saved, setSaved] = useState<SavedStyle[]>([]);
  const [savedPick, setSavedPick] = useState<string | null>(null);
  const setBusiness = useCallback((b: Biz["id"], remember = true) => {
    setBusinessRaw(b); setSavedPick(null);
    const stored = readLangPair(b);
    if (stored || !langTouched) { setPairRaw(defaultPair(stored, languages?.[b] ?? "ru")); setLangTouched(!!stored); }
    if (remember) try { localStorage.setItem(LAST_BIZ_KEY, b); } catch { /* private mode: fine */ }
  }, [langTouched, languages]);
  // localStorage exists only in the browser: saved styles and the business used last
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only storage
    setSaved(readSavedStyles());
    { const stored = readLangPair(businesses[0].id); if (stored) { setPairRaw(defaultPair(stored, languages?.[businesses[0].id] ?? "ru")); setLangTouched(true); } }
    try { const last = localStorage.getItem(LAST_BIZ_KEY); if (last && businesses.some((b) => b.id === last) && last !== businesses[0].id) setBusiness(last as Biz["id"], false); } catch { /* none */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  const mine = saved.filter((x) => x.business === business);
  const picked = mine.find((x) => x.name === savedPick) ?? null;
  useEffect(() => {
    if (!files[0]) { setUrl(null); return; }
    const u = URL.createObjectURL(files[0]);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [files]);

  /** SA loadFile: the file is checked and read (length) on the start screen; the project is made only by a button. */
  const pick = useCallback(async (list: FileList | File[]) => {
    const chosen = Array.from(list);
    setProblems([]);
    const first = checkSources(chosen.map((f) => ({ name: f.name, type: f.type, bytes: f.size })));
    if (first.length) { setProblems(first.map((p) => p.text)); return; }
    setBusy("read");
    try {
      const ms: Array<{ duration: number }> = [];
      for (const f of chosen) {
        try { ms.push(await probeVideoFile(f)); } catch (e) { setProblems([`«${f.name}»: ${errorMessage(e)}`]); return; }
      }
      const second = checkSources(chosen.map((f, i) => ({ name: f.name, type: f.type, bytes: f.size, seconds: ms[i].duration })));
      if (second.length) { setProblems(second.map((p) => p.text)); return; }
      setFiles(chosen); setMetas(ms);
    } finally { setBusy(""); }
  }, []);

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

  async function create(mode: Mode) {
    if (!files.length) return;
    const auto = mode === "auto";
    setBusy(mode); setProblems([]);
    try {
      const d = defaults[business];
      let firstId = "";
      for (let i = 0; i < files.length; i++) {
        const f = files[i], m = metas[i];
        const style = d?.style && picked ? applySavedStyle(d.style as MontageStyle, picked) : d?.style;
        const base = { speechLanguage: lang, duration: m.duration, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style, frame: d?.frame ?? { format: "source", fit: "cover", pan: 0.5 }, ...startMusicDoc(d) };
        // the text that is said (scenario or a transcript file) becomes the captions; recognition later only times it (SA alignScript)
        const said = i === 0 ? (transcript?.text || script).trim() : "";
        const words = said && d?.style ? wordsFromPaste(said, m.duration) : [];
        const withText = words.length ? { ...base, ...withWords({ ...(base as unknown as MontageProject) }, words, lang) } : base;
        // «Смонтировать с ИИ»: the editor starts the automatic montage on open (SA auto-run); Polar sends no frames of the video to the AI.
        // «Сделать титры» and «Вручную»: no autoMontage in the project — nothing paid ever starts by itself
        const doc = auto ? { ...withText, autoMontage: { request: brief.trim().slice(0, 2000), frames: business !== "polar", at: new Date().toISOString() } } : withText;
        const r = await api<{ id: string }>("/api/video/projects", { method: "POST", body: { business, title: f.name.replace(/\.[^.]+$/, ""), source: { name: f.name, bytes: f.size, durationSec: m.duration }, language: lang, doc } });
        await putFile(sourceKey(r.id), f);
        firstId ||= r.id;
      }
      saveLangPair(business, pair);
      router.push(mode === "captions" ? captionsOnlyHref(`/content/video/${firstId}`, pair.captions) : `/content/video/${firstId}`);
    } catch (e) {
      setProblems([errorMessage(e)]);
      setBusy("");
    }
  }

  const f0 = files[0], m0 = metas[0];
  const style = (b: Biz["id"]) => defaults[b]?.style as { palette?: Palette; fontFamily?: string } | undefined;
  return (
    <section className="space-y-3" aria-label={t("montage.start.aria")} data-testid="montage-start" id="montage-start">
      <label
        className={clsx("flex min-h-[180px] cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 px-4 py-8 text-center transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink",
          drag ? "border-dashed border-primary bg-primary/5" : f0 ? "border-solid border-line bg-white" : "border-dashed border-line bg-white hover:border-primary")}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) void pick(e.dataTransfer.files); }} data-testid="start-drop">
        <input ref={input} type="file" accept="video/*" multiple className="sr-only" data-testid="video-input" aria-label={t("montage.start.fileAria")}
          onChange={(e) => { const l = e.target.files; if (l?.length) void pick(l); e.target.value = ""; }} />
        <Icon name="reel" className="h-9 w-9 text-muted" />
        {f0 && m0 ? <>
          <b className="text-lg">{f0.name}{files.length > 1 ? ` + ${files.length - 1}` : ""}</b>
          <span className="text-sm text-muted">{(f0.size / 1e6).toFixed(1)} {t("montage.autoRun.mb")} · {m0.duration.toFixed(1)} {t("montage.tl.sec")} · {t("montage.start.replace")}</span>
        </> : <>
          <b className="text-xl">{busy === "read" ? t("montage.start.reading") : t("montage.start.dropBig")}</b>
          <span className="text-sm text-muted">{t("montage.start.dropHint", { files: limits.files, mb: limits.mb, seconds: limits.seconds })}</span>
        </>}
      </label>
      {problems.length > 0 && <ul role="alert" className="space-y-1 text-sm text-bad-text" data-testid="video-problems">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}

      {f0 && (
        <div className="space-y-3" data-testid="start-actions">
          <LangPairPicker value={pair} onChange={setPair} disabled={!!busy} />
          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" className="btn-primary min-h-[64px] text-lg" disabled={!!busy} onClick={() => void create("captions")} data-testid="start-captions">{busy === "captions" ? t("montage.start.creating") : t("montage.start.captionsOnly")}</button>
            <button type="button" className="btn-ghost min-h-[64px] border-2 border-ink text-lg font-semibold" disabled={!!busy} onClick={() => void create("auto")} data-testid="start-create">{busy === "auto" ? t("montage.start.creating") : t("montage.start.create")}</button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {businesses.length > 1 && (
              <div className="inline-flex overflow-hidden rounded-full border border-line" role="radiogroup" aria-label={t("montage.start.bizAria")} data-testid="start-biz">
                {businesses.map((b) => <button key={b.id} type="button" role="radio" aria-checked={business === b.id} onClick={() => setBusiness(b.id)} data-testid={`start-biz-${b.id}`}
                  className={clsx("min-h-[32px] px-3 font-semibold", business === b.id ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone")}>{b.name}</button>)}
              </div>
            )}
            {businesses.length === 1 && <span className="chip bg-stone text-ink" data-testid="start-biz-one">{businesses[0].name}</span>}
            <span className="text-xs text-muted" data-testid="start-captions-hint">{t("montage.start.captionsOnlyHint")}</span>
          </div>
        </div>
      )}
      {!f0 && <span className="sr-only" data-testid="need-video-reason">{t("montage.start.needVideo")}</span>}

      <details className="card p-0" data-testid="start-more">
        <summary className="cursor-pointer p-3 text-sm font-semibold text-muted">{t("montage.start.more")}</summary>
        <div className="space-y-4 p-3 pt-0">
          {url && <video src={url} controls playsInline preload="metadata" className="block max-h-[52vh] w-full rounded-xl bg-ink object-contain" aria-label={t("montage.start.previewAria")} data-testid="start-preview" />}
          {f0 && <button type="button" className="btn-quiet" disabled={!!busy} onClick={() => { setFiles([]); setMetas([]); }} data-testid="start-remove">{t("montage.start.remove")}</button>}
          <div>
            <h3 className="mb-2 text-sm font-semibold">{businesses.length > 1 ? t("montage.start.pickStyle") : t("montage.start.style")}</h3>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("montage.start.style")}>
              {businesses.map((b) => {
                const st = style(b.id), on = business === b.id;
                return (
                  <button key={b.id} type="button" role="radio" aria-checked={on} data-testid={`start-style-${b.id}`}
                    className={clsx("flex min-h-[72px] flex-col items-start gap-1 rounded-xl border p-3 text-left", on ? "border-ink ring-2 ring-ink" : "border-line hover:bg-stone")}
                    onClick={() => setBusiness(b.id)}>
                    <span className="flex w-full items-center gap-2">
                      <b className="flex-1">{b.name}</b>
                      {st?.palette && <span className="flex gap-1" aria-hidden="true">{[st.palette.dark, st.palette.accent, st.palette.light].map((c, k) => <i key={k} className="h-5 w-5 rounded-md border border-line" style={{ background: c }} />)}</span>}
                      {on && <Icon name="check" className="h-4 w-4" />}
                    </span>
                    <span className="text-xs text-muted">{[defaults[b.id]?.label, st?.fontFamily ? firstFamily(st.fontFamily) : ""].filter(Boolean).join(" · ")}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {mine.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="start-saved-styles">
              <span className="text-muted">{t("montage.start.mine")}</span>
              {mine.map((x) => (
                <button key={x.name} type="button" aria-pressed={savedPick === x.name} onClick={() => setSavedPick(savedPick === x.name ? null : x.name)}
                  className={clsx("chip-btn inline-flex min-h-[36px] items-center gap-2 rounded-full border px-3 font-semibold", savedPick === x.name ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>
                  <i className="h-3 w-3 rounded-full border border-line" style={{ background: x.accent }} aria-hidden="true" />{x.name}</button>
              ))}
            </div>
          )}
          {!langTouched && <p className="text-xs text-muted" data-testid="speech-lang-from-brand">{t("montage.start.langFromBrand", { name: businesses.find((b) => b.id === business)?.name ?? "" })}</p>}
          <label className="block"><span className="label">{t("montage.start.brief")}</span>
            <textarea className="input" rows={3} maxLength={1500} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={t("montage.start.briefPlaceholder")} data-testid="start-brief" /></label>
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
          <button type="button" className="btn-ghost min-h-[44px]" disabled={!f0 || !!busy} onClick={() => void create("manual")} data-testid="start-manual">{busy === "manual" ? t("montage.start.creating") : t("montage.start.manual")}</button>
        </div>
      </details>
    </section>
  );
}
