"use client";
/**
 * New montage — port of Social Assist's montage start screen (`montage-editor.tsx`, data-mode=start; 07.12 WP9) in the panel's look:
 * a drop zone (file name, size, length, «заменить»), the source preview, «Убрать видео», the brand style as cards (swatches, font,
 * pack), the speech language as chips (follows the brand until picked by hand), the brief, «Сценарий» (the text that is said:
 * captions take it, recognition only times it), «Дополнительно» (a ready transcript file: SRT / VTT / JSON / text), and two buttons:
 * «Смонтировать» (the automatic montage starts as soon as the editor opens: SA auto-run), «Только титры» (08.12: no AI — the editor
 * opens on «Титры», gets the words by itself and builds the brand captions; no plaques, b-roll or zooms) and «Вручную» (nothing runs).
 * Panel extras kept: up to 3 files at once (each its own project), file limits, the business's default track. Nothing is uploaded here.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { checkSources } from "@/lib/video-editor/limits";
import { probeVideoFile } from "@/lib/video-editor/client/media";
import { putFile, sourceKey } from "@/lib/video-editor/client/idb";
import { wordsFromPaste } from "@/lib/video-editor/transcript";
import { withWords } from "@/lib/video-editor/engine";
import type { MontageProject, Palette } from "@/lib/montage/types";
import { Icon } from "@/components/ui";
import { applySavedStyle, readSavedStyles, type SavedStyle } from "@/lib/video-editor/saved-styles";
import type { MontageStyle } from "@/lib/montage/types";
import { t } from "@/i18n";
import { captionsOnlyHref } from "@/lib/video-editor/speech-source";

type Lang = "lv" | "ru" | "en";
/** «Смонтировать» (AI montage), «Только титры» (no AI: words → brand captions), «Вручную» (the editor, nothing runs) */
type Mode = "auto" | "captions" | "manual";
type Biz = { id: "polar" | "homestory"; name: string };
/** Per business: the brand style pack's montage style, output frame and music settings (`projectDefaults`). */
type Defaults = { style: unknown; frame: { format: string; fit: string; pan: number }; music: Record<string, unknown>; defaultTrack?: { id: string; name: string } | null; label?: string };
type Props = { businesses: Biz[]; defaults: Record<string, Defaults>; languages?: Record<string, Lang>; limits: { files: number; mb: number; seconds: number } };

/** The default track of the business (library) goes into a new project's music settings; nothing when none is set. */
function startMusicDoc(d?: Defaults) {
  return d?.defaultTrack ? { music: { name: d.defaultTrack.name.slice(0, 200), trackId: d.defaultTrack.id, ...d.music } } : {};
}
const LANGS: Array<[Lang, () => string]> = [["ru", () => t("montage.start.langRu")], ["lv", () => t("montage.start.langLv")], ["en", () => t("montage.start.langEn")]];
const firstFamily = (stack: string) => stack.split(",")[0]?.replace(/["']/g, "").trim() ?? "";

export function VideoStart({ businesses, defaults, languages, limits }: Props) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const transcriptInput = useRef<HTMLInputElement>(null);
  const [business, setBusiness] = useState<Biz["id"]>(businesses[0].id);
  const [lang, setLangRaw] = useState<Lang>(languages?.[businesses[0].id] ?? "ru");
  const [langTouched, setLangTouched] = useState(false);
  const setLang = (l: Lang) => { setLangTouched(true); setLangRaw(l); };
  const [files, setFiles] = useState<File[]>([]);
  const [metas, setMetas] = useState<Array<{ duration: number }>>([]);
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
  // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage exists only in the browser
  useEffect(() => { setSaved(readSavedStyles()); }, []);
  const mine = saved.filter((x) => x.business === business);
  const picked = mine.find((x) => x.name === savedPick) ?? null;
  useEffect(() => {
    if (!files[0]) { setUrl(null); return; }
    const u = URL.createObjectURL(files[0]);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [files]);

  /** SA loadFile: the file is checked and read (length) on the start screen; the project is made only by a button. */
  async function pick(list: FileList | File[]) {
    const picked = Array.from(list);
    setProblems([]);
    const first = checkSources(picked.map((f) => ({ name: f.name, type: f.type, bytes: f.size })));
    if (first.length) { setProblems(first.map((p) => p.text)); return; }
    setBusy("read");
    try {
      const ms: Array<{ duration: number }> = [];
      for (const f of picked) {
        try { ms.push(await probeVideoFile(f)); } catch (e) { setProblems([`«${f.name}»: ${errorMessage(e)}`]); return; }
      }
      const second = checkSources(picked.map((f, i) => ({ name: f.name, type: f.type, bytes: f.size, seconds: ms[i].duration })));
      if (second.length) { setProblems(second.map((p) => p.text)); return; }
      setFiles(picked); setMetas(ms);
    } finally { setBusy(""); }
  }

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
        // «Смонтировать»: the editor starts the automatic montage on open (SA auto-run); Polar sends no frames of the video to the AI.
        // «Только титры» and «Вручную»: no autoMontage in the project — nothing paid ever starts by itself
        const doc = auto ? { ...withText, autoMontage: { request: brief.trim().slice(0, 2000), frames: business !== "polar", at: new Date().toISOString() } } : withText;
        const r = await api<{ id: string }>("/api/video/projects", { method: "POST", body: { business, title: f.name.replace(/\.[^.]+$/, ""), source: { name: f.name, bytes: f.size, durationSec: m.duration }, language: lang, doc } });
        await putFile(sourceKey(r.id), f);
        firstId ||= r.id;
      }
      router.push(mode === "captions" ? captionsOnlyHref(`/content/video/${firstId}`) : `/content/video/${firstId}`);
    } catch (e) {
      setProblems([errorMessage(e)]);
      setBusy("");
    }
  }

  const f0 = files[0], m0 = metas[0];
  const style = (b: Biz["id"]) => defaults[b]?.style as { palette?: Palette; fontFamily?: string } | undefined;
  return (
    <section className="card space-y-4 p-4" aria-label={t("montage.start.aria")} data-testid="montage-start" id="montage-start">
      <div>
        <h2 className="h2">{t("montage.start.title")}</h2>
        <p className="text-sm text-muted">{t("montage.start.lead")}</p>
      </div>
      <label
        className={clsx("flex cursor-pointer flex-col items-start gap-1 rounded-xl border-2 px-4 py-6 transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink",
          drag ? "border-dashed border-primary bg-primary/5" : f0 ? "border-solid border-line" : "border-dashed border-line hover:border-primary")}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) void pick(e.dataTransfer.files); }} data-testid="start-drop">
        <input ref={input} type="file" accept="video/*" multiple className="sr-only" data-testid="video-input" aria-label={t("montage.start.fileAria")}
          onChange={(e) => { const l = e.target.files; if (l?.length) void pick(l); e.target.value = ""; }} />
        {f0 && m0 ? <>
          <b className="text-body">{f0.name}{files.length > 1 ? ` + ${files.length - 1}` : ""}</b>
          <span className="text-sm text-muted">{(f0.size / 1e6).toFixed(1)} {t("montage.autoRun.mb")} · {m0.duration.toFixed(1)} {t("montage.tl.sec")} · {t("montage.start.replace")}</span>
        </> : <>
          <span className="flex items-center gap-2"><Icon name="reel" className="h-6 w-6 text-muted" /><b className="text-body">{busy === "read" ? t("montage.start.reading") : t("montage.start.dropTitle")}</b></span>
          <span className="text-sm text-muted">{t("montage.start.dropHint", { files: limits.files, mb: limits.mb, seconds: limits.seconds })}</span>
        </>}
      </label>
      {url && <video src={url} controls playsInline preload="metadata" className="block max-h-[52vh] w-full rounded-xl bg-ink object-contain" aria-label={t("montage.start.previewAria")} data-testid="start-preview" />}
      {f0 && <button type="button" className="btn-quiet" disabled={!!busy} onClick={() => { setFiles([]); setMetas([]); }} data-testid="start-remove">{t("montage.start.remove")}</button>}
      {problems.length > 0 && <ul role="alert" className="space-y-1 text-sm text-bad-text" data-testid="video-problems">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}

      <div>
        <h3 className="mb-2 text-sm font-semibold">{businesses.length > 1 ? t("montage.start.pickStyle") : t("montage.start.style")}</h3>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("montage.start.style")}>
          {businesses.map((b) => {
            const st = style(b.id), on = business === b.id;
            return (
              <button key={b.id} type="button" role="radio" aria-checked={on} data-testid={`start-style-${b.id}`}
                className={clsx("flex min-h-[72px] flex-col items-start gap-1 rounded-xl border p-3 text-left", on ? "border-ink ring-2 ring-ink" : "border-line hover:bg-stone")}
                onClick={() => { setBusiness(b.id); setSavedPick(null); if (!langTouched) setLangRaw(languages?.[b.id] ?? "ru"); }}>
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

      <fieldset>
        <legend className="mb-2 text-sm font-semibold">{t("montage.start.lang")}</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("montage.start.lang")} data-testid="speech-language">
          {LANGS.map(([v, name]) => <button key={v} type="button" role="radio" aria-checked={lang === v} className={clsx("chip-btn min-h-[44px] rounded-field border px-5 text-sm font-semibold", lang === v ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")} onClick={() => setLang(v)}>{name()}</button>)}
        </div>
        {!langTouched && <p className="mt-1 text-xs text-muted" data-testid="speech-lang-from-brand">{t("montage.start.langFromBrand", { name: businesses.find((b) => b.id === business)?.name ?? "" })}</p>}
      </fieldset>

      {f0 && <label className="block"><span className="label">{t("montage.start.brief")}</span>
        <textarea className="input" rows={3} maxLength={1500} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={t("montage.start.briefPlaceholder")} data-testid="start-brief" /></label>}
      <details className="rounded-xl border border-line p-3">
        <summary className="cursor-pointer text-sm font-semibold text-muted">{t("montage.start.script")}</summary>
        <label className="mt-2 block"><span className="label">{t("montage.start.scriptLabel")}</span>
          <textarea className="input" rows={5} value={script} onChange={(e) => setScript(e.target.value)} data-testid="start-script" /></label>
      </details>
      <details className="rounded-xl border border-line p-3">
        <summary className="cursor-pointer text-sm font-semibold text-muted">{t("montage.start.advanced")}</summary>
        <div className="mt-2 space-y-1 text-sm">
          <span className="font-semibold">{t("montage.start.transcriptFile")}</span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-ghost" onClick={() => transcriptInput.current?.click()}>{t("montage.start.choose")}</button>
            <span className="text-muted">{transcript ? transcript.name : t("montage.start.transcriptHint")}</span>
            {transcript && <button type="button" className="btn-quiet" onClick={() => setTranscript(null)}>{t("montage.start.remove")}</button>}
          </div>
          <input ref={transcriptInput} type="file" hidden accept=".srt,.vtt,.json,.txt,text/vtt,application/x-subrip,application/json,text/plain" aria-label={t("montage.start.transcriptFile")}
            onChange={async (e) => { const tf = e.target.files?.[0]; e.target.value = ""; if (tf) setTranscript({ name: tf.name, text: (await tf.text()).slice(0, 200_000) }); }} />
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary min-h-[44px]" disabled={!f0 || !!busy} onClick={() => void create("auto")} data-testid="start-create">{busy === "auto" ? t("montage.start.creating") : t("montage.start.create")}</button>
        <button type="button" className="btn-ghost min-h-[44px] border-2 border-ink font-semibold" disabled={!f0 || !!busy} onClick={() => void create("captions")} data-testid="start-captions">{busy === "captions" ? t("montage.start.creating") : t("montage.start.captionsOnly")}</button>
        <button type="button" className="btn-ghost min-h-[44px]" disabled={!f0 || !!busy} onClick={() => void create("manual")} data-testid="start-manual">{busy === "manual" ? t("montage.start.creating") : t("montage.start.manual")}</button>
        {!f0 && <span className="text-sm text-muted" data-testid="need-video-reason">{t("montage.start.needVideo")}</span>}
      </div>
      {f0 && <p className="text-xs text-muted" data-testid="start-captions-hint">{t("montage.start.captionsOnlyHint")}</p>}
    </section>
  );
}
