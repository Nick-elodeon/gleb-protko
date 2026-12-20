"use client";
/**
 * «Стиль бренда» — ОДНА живая карточка на весь сервис. Открывается нажатием на любой показ стиля (старт видео, чипы стилей,
 * «Применить стиль бренда», «Знания бренда») и показывает, что внутри, и даёт это поменять:
 *   — слева/сверху ПРЕДПРОСМОТР на кадре (кадр ролика, если открыта из ролика; иначе кадр в цветах бренда): титры (шрифт, размер,
 *     цвет, акцент, обводка, высота), плашка, метка музыки; рисуется на клиенте из значений пакета и меняется при каждой правке;
 *   — поля группами: шрифты, цвета, титры, плашки, музыка, кадр;
 *   — каждое значение меняется кликом/вводом СРАЗУ и само сохраняется в стиль бренда этого бизнеса (PUT /api/content/brand со stylePack,
 *     с короткой паузой, чтобы ползунок не слал запрос на каждый пиксель): «Сохранено» и «Отменить последнее изменение», без кнопки «Сохранить»;
 *     «Сбросить к изученному» (с подтверждением), «Сохранить как мой стиль».
 * Это НЕ окно и НЕ шторка: блок раскрывается на месте, под тем, что на него нажали (`BrandStyleCard`, `useBrandCard`).
 * Кто не может писать — смотрит: поля выключены и сказано почему. Тот же редактор (`BrandStyleEditor`) стоит в «Знаниях бренда».
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { FontPicker } from "@/components/ui/font-picker";
import { FONT_GROUPS, plaqueFontOptions } from "@/lib/video-editor/plaques";
import { api, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";
import type { StylePack } from "@/lib/content/style-pack";
import { ASPECTS, CAPTION_LOOKS, packChanged, packProblem, previewOf, savedStyleOfPack, stylePackPatch, summaryOf, type StyleSummary } from "@/lib/content/brand-card";
import { saveStyle } from "@/lib/video-editor/saved-styles";
import { loadBundledFace } from "@/lib/video-editor/client/fonts";

type Business = "polar" | "homestory";
export type LearnedBrief = { status: string; error?: string | null; applied?: number | null; finishedAt?: string | null; versions: { v: number; at: string; source: string; posts: number; label: string }[] };
export type BrandCardData = { style: StylePack; customized: boolean; ownerSections: string[]; learned: LearnedBrief; canWrite: boolean; name?: string };

export const lookLabel = (l: string) => (l === "word" ? t("content.brandCard.look.word") : l === "karaoke" ? t("content.brandCard.look.karaoke") : l === "block" ? t("content.brandCard.look.block") : t("content.brandCard.look.phrase"));
export const aspectLabel = (a: string) => (a === "portrait" ? t("content.brandCard.aspect.portrait") : a === "square" ? t("content.brandCard.aspect.square") : t("content.brandCard.aspect.reel"));

/** Brand-coloured stand-in for a frame, or the project's own frame (a still image or the first second of the video). */
export function BrandStylePreview({ view, sample, brandName, frameUrl, videoUrl, compact, className }: {
  view: StyleSummary; sample: string; brandName?: string; frameUrl?: string | null; videoUrl?: string | null; compact?: boolean; className?: string;
}) {
  const p = useMemo(() => previewOf(view, sample), [view, sample]);
  const c = p.caption;
  const family = c.fontFamily;
  useEffect(() => {
    for (const f of [view.fonts.heading, view.fonts.body]) void loadBundledFace(f, 400).catch(() => undefined);
    void loadBundledFace(view.fonts.heading, 700).catch(() => undefined);
    void loadBundledFace(view.fonts.body, 700).catch(() => undefined);
  }, [view.fonts.heading, view.fonts.body]);
  const shadow = [c.shadow ? "0 0.08em 0.25em rgba(0,0,0,.55)" : "", c.stroke ? "0 0 0.06em #000, 0 0 0.12em #000" : ""].filter(Boolean).join(", ");
  const own = Boolean(frameUrl || videoUrl);
  return (
    <div className={clsx("relative overflow-hidden rounded-xl border border-line", className)} style={{ aspectRatio: compact ? "3 / 4" : p.ratio, containerType: "inline-size", background: `linear-gradient(160deg, ${p.frame.surface}, ${p.frame.alt})` }}
      data-testid="brand-preview" data-own-frame={own ? "" : undefined} data-look={c.look}>
      {videoUrl ? <video src={`${videoUrl}#t=1`} muted playsInline preload="metadata" className="absolute inset-0 h-full w-full object-cover" aria-hidden="true" />
        : frameUrl ? <img src={frameUrl} alt="" className="absolute inset-0 h-full w-full object-cover" /> : null}
      {!compact && brandName && (
        <div className="absolute left-[6cqw] top-[7cqw] max-w-[70%] rounded-[1.4cqw] px-[3cqw] py-[1.6cqw] text-[3.6cqw] font-bold leading-tight" data-testid="brand-preview-plaque"
          style={{ background: p.plaque.dark, color: p.plaque.text, borderLeft: `1.2cqw solid ${p.plaque.accent}`, fontFamily: `"${view.fonts.heading}", sans-serif` }}>{brandName}</div>
      )}
      <div className="absolute inset-x-0 flex justify-center px-[6cqw]" style={{ top: `${c.topPct}%`, transform: "translateY(-50%)" }}>
        <div className="text-center" data-testid="brand-preview-caption" data-size={c.fontSizeCqw} data-y={c.topPct}
          style={{ fontFamily: family, fontSize: `${compact ? Math.max(c.fontSizeCqw * 1.5, 9) : c.fontSizeCqw}cqw`, fontWeight: c.fontWeight, color: c.color, lineHeight: 1.12, textTransform: c.upper ? "uppercase" : "none", textShadow: shadow || undefined,
            ...(c.box ? { background: c.box.background, padding: `${c.box.padCqw}cqw`, borderRadius: `${c.box.radiusCqw}cqw` } : {}) }}>
          {c.lines.map((line, i) => (
            <div key={i}>{line.map((w, k) => <span key={k} style={w.accent ? { color: c.accent } : undefined}>{k > 0 ? " " : ""}{w.text}</span>)}</div>
          ))}
        </div>
      </div>
      {!compact && <div className="absolute bottom-[3cqw] left-[4cqw] right-[4cqw] h-[1.2cqw] rounded-full" style={{ background: p.plaque.accent, opacity: 0.9 }} aria-hidden="true" />}
    </div>
  );
}

const MUSIC_LINE = (m: ReturnType<typeof previewOf>["music"]) => t("content.brandCard.musicLine", { mood: m.mood || t("content.brandCard.musicNoMood"), vol: m.volumePct }) + (m.duck ? t("content.brandCard.musicDuck") : "");

function Group({ title, hint, children, testId }: { title: string; hint?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-2 rounded-xl border border-line bg-white p-3" data-testid={testId}>
      <div><h3 className="text-sm font-semibold text-ink">{title}</h3>{hint && <p className="text-xs text-muted">{hint}</p>}</div>
      {children}
    </section>
  );
}

function ColorField({ label, value, onChange, disabled, testId }: { label: string; value: string; onChange: (v: string) => void; disabled: boolean; testId: string }) {
  return (
    <label className="flex min-h-[44px] items-center gap-2 text-sm">
      <input type="color" className="h-9 w-11 cursor-pointer rounded-md border border-field-line bg-white p-0.5 disabled:cursor-not-allowed" value={value} disabled={disabled} data-testid={testId}
        onChange={(e) => onChange(e.target.value.toUpperCase())} />
      <span className="min-w-0"><span className="block">{label}</span><span className="block text-xs text-muted">{value.toUpperCase()}</span></span>
    </label>
  );
}

function Slider({ label, value, min, max, step, onChange, disabled, shown, testId }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; disabled: boolean; shown: string; testId: string }) {
  return (
    <label className="block text-sm"><span className="flex justify-between"><span>{label}</span><span className="text-muted">{shown}</span></span>
      <input type="range" className="w-full" min={min} max={max} step={step} value={value} disabled={disabled} data-testid={testId} onChange={(e) => onChange(Number(e.target.value))} /></label>
  );
}

type EditorProps = {
  business: Business; data: BrandCardData; sample: string; brandName?: string; frameUrl?: string | null; videoUrl?: string | null;
  /** the pack was saved / reset / undone: the callers refresh what they show */
  onSaved?: (pack: StylePack) => void;
  /** learn from the brand's Instagram again (the «Знания бренда» screen) */
  onLearn?: () => void;
  /** a narrow place (the editor's side panel): a smaller frame, one column */
  compact?: boolean;
};

/** pause after the last edit before it is saved: a slider drag or a colour pick is one save, not one per step */
export const AUTOSAVE_MS = 500;
const UNDO_DEPTH = 20;
type SaveState = "idle" | "pending" | "saving" | "saved" | "error";

/** Preview + fields + status line. Every edit shows at once and saves itself. Inline in the screens and in «Знания бренда». */
export function BrandStyleEditor({ business, data, sample, brandName, frameUrl, videoUrl, onSaved, onLearn, compact }: EditorProps) {
  const [saved, setSaved] = useState<StylePack>(data.style);
  const [draft, setDraft] = useState<StylePack>(data.style);
  const [state, setState] = useState<SaveState>("idle");
  const [busy, setBusy] = useState<"reset" | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [mine, setMine] = useState<string | null>(null);
  const [learned, setLearned] = useState(data.learned);
  const [confirmReset, setConfirmReset] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  const canWrite = data.canWrite;
  const problem = useMemo(() => packProblem(draft), [draft]);
  const draftRef = useRef(draft); const savedRef = useRef(saved);
  const history = useRef<StylePack[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef(false); const again = useRef(false); const undoing = useRef(false);
  const onSavedRef = useRef(onSaved); onSavedRef.current = onSaved;

  const q = `?business=${business}`;
  const commit = useCallback(async () => {
    if (inflight.current) { again.current = true; return; }
    const d = draftRef.current, s = savedRef.current;
    if (!packChanged(d, s)) { setState((x) => (x === "pending" ? "idle" : x)); return; }
    if (packProblem(d)) { setState("error"); return; }
    inflight.current = true; setState("saving"); setErr("");
    const isUndo = undoing.current; undoing.current = false;
    try {
      const r = await api<{ kit: { style: StylePack } }>(`/api/content/brand${q}`, { method: "PUT", body: { stylePack: stylePackPatch(d, s) } });
      const next = r.kit.style;
      if (!isUndo) { history.current.push(s); if (history.current.length > UNDO_DEPTH) history.current.shift(); }
      setUndoCount(history.current.length);
      savedRef.current = next; setSaved(next);
      if (!packChanged(draftRef.current, d)) { draftRef.current = next; setDraft(next); } // no newer edit meanwhile: show what the server kept
      setState("saved"); onSavedRef.current?.(next);
    } catch (e) { setErr(errorMessage(e)); setState("error"); }
    inflight.current = false;
    if (again.current) { again.current = false; void commit(); }
  }, [q]);
  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setState("pending");
    timer.current = setTimeout(() => { timer.current = null; void commit(); }, AUTOSAVE_MS);
  }, [commit]);
  // leaving the screen with a pending edit: save it now, not never
  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; void commit(); } }, [commit]);

  const set = (fn: (p: StylePack) => StylePack) => {
    if (!canWrite) return;
    const next = fn(draftRef.current);
    draftRef.current = next; setDraft(next); setNote(""); setErr(""); schedule();
  };
  const sub = (patch: Partial<StylePack["video"]["subtitles"]>) => set((p) => ({ ...p, video: { ...p.video, subtitles: { ...p.video.subtitles, ...patch } } }));
  const plaque = (patch: Partial<StylePack["video"]["plaque"]>) => set((p) => ({ ...p, video: { ...p.video, plaque: { ...p.video.plaque, ...patch } } }));
  const music = (patch: Partial<StylePack["video"]["music"]>) => set((p) => ({ ...p, video: { ...p.video, music: { ...p.video.music, ...patch } } }));
  const colors = (patch: Partial<StylePack["palette"]>) => set((p) => ({ ...p, palette: { ...p.palette, ...patch } }));

  /** «Отменить последнее изменение»: back to the pack before the last save (saved the same way, so it holds after a reload) */
  function undo() {
    const prev = history.current.pop();
    if (!prev || !canWrite) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setUndoCount(history.current.length);
    draftRef.current = prev; setDraft(prev); setNote(""); setErr("");
    undoing.current = true; void commit();
  }
  async function reset() {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setBusy("reset"); setErr(""); setNote(""); setConfirmReset(false);
    try {
      const r = await api<{ kit: { style: StylePack }; learned?: LearnedBrief }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply" } });
      history.current.push(savedRef.current); setUndoCount(history.current.length);
      savedRef.current = r.kit.style; draftRef.current = r.kit.style; setSaved(r.kit.style); setDraft(r.kit.style);
      if (r.learned) setLearned(r.learned); setNote(hasLearned ? t("content.brandCard.resetDoneLearned") : t("content.brandCard.resetDoneDefault")); setState("idle"); onSaved?.(r.kit.style);
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(null);
  }
  const hasLearned = learned.versions.length > 0 && learned.applied !== null;
  const off = !canWrite;
  const view = useMemo(() => summaryOf(draft), [draft]);
  const fonts = useMemo(() => plaqueFontOptions(), []);
  const s = draft.video.subtitles;
  const status = !canWrite ? "" : problem ? t("content.brandCard.invalid", { why: problem }) : state === "pending" || state === "saving" ? t("content.brandCard.saving") : state === "saved" ? t("content.brandCard.saved") : "";
  const cols = compact ? "" : "sm:grid-cols-2";

  return (
    <div className="space-y-3" data-testid="brand-card">
      <div className={clsx("mx-auto w-full", compact ? "max-w-[190px]" : "max-w-[260px]")}><BrandStylePreview view={view} sample={sample} brandName={brandName} frameUrl={frameUrl} videoUrl={videoUrl} /></div>
      <p className="text-center text-xs text-muted" data-testid="brand-preview-music">{MUSIC_LINE(previewOf(view, sample).music)}</p>
      <p className="text-center text-xs text-muted">{draft.label}{data.customized ? t("content.brandCard.hasEdits") : ""}</p>
      {!canWrite && <p role="status" className="rounded-lg bg-stone p-2 text-sm" data-testid="brand-readonly">{t("content.brandCard.readOnly")}</p>}

      <Group title={t("content.brandCard.g.fonts")} testId="brand-g-fonts">
        <div className={clsx("grid gap-2", cols)}>
          <FontPicker label={t("content.brandCard.f.heading")} value={draft.fonts.heading} options={fonts} groups={FONT_GROUPS} disabled={off} testId="brand-font-heading" onChange={(f) => set((p) => ({ ...p, fonts: { ...p.fonts, heading: f } }))} />
          <FontPicker label={t("content.brandCard.f.body")} value={draft.fonts.body} options={fonts} groups={FONT_GROUPS} disabled={off} testId="brand-font-body" onChange={(f) => set((p) => ({ ...p, fonts: { ...p.fonts, body: f } }))} />
        </div>
      </Group>

      <Group title={t("content.brandCard.g.colors")} hint={t("content.brandCard.g.colorsHint")} testId="brand-g-colors">
        <div className="grid grid-cols-2 gap-x-3">
          <ColorField label={t("content.brandCard.c.surface")} value={draft.palette.surface} disabled={off} testId="brand-color-surface" onChange={(v) => colors({ surface: v })} />
          <ColorField label={t("content.brandCard.c.alt")} value={draft.palette.alt} disabled={off} testId="brand-color-alt" onChange={(v) => colors({ alt: v })} />
          <ColorField label={t("content.brandCard.c.ink")} value={draft.palette.ink} disabled={off} testId="brand-color-ink" onChange={(v) => colors({ ink: v })} />
          <ColorField label={t("content.brandCard.c.accent")} value={draft.palette.accent} disabled={off} testId="brand-color-accent" onChange={(v) => colors({ accent: v })} />
        </div>
      </Group>

      <Group title={t("content.brandCard.g.captions")} testId="brand-g-captions">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("content.brandCard.f.look")}>
          {CAPTION_LOOKS.map((l) => (
            <button key={l} type="button" role="radio" aria-checked={s.look === l} disabled={off} data-testid={`brand-look-${l}`}
              onClick={() => sub({ look: l, ...(l === "word" ? { wordMode: "single" as const } : s.look === "word" ? { wordMode: "reveal-fade" as const } : {}) })}
              className={clsx("min-h-[40px] rounded-lg border px-3 text-sm font-semibold disabled:opacity-60", s.look === l ? "border-primary bg-primary/5" : "border-line hover:bg-stone")}>{lookLabel(l)}</button>
          ))}
        </div>
        <Slider label={t("content.brandCard.f.size")} value={s.sizePct} min={3} max={12} step={0.2} shown={`${s.sizePct.toFixed(1)}%`} disabled={off} testId="brand-size" onChange={(v) => sub({ sizePct: +v.toFixed(1) })} />
        <Slider label={t("content.brandCard.f.height")} value={s.y} min={0.4} max={0.9} step={0.01} shown={`${Math.round(s.y * 100)}%`} disabled={off} testId="brand-height" onChange={(v) => sub({ y: +v.toFixed(2) })} />
        <div className="grid grid-cols-2 gap-x-3">
          <ColorField label={t("content.brandCard.f.textColor")} value={s.color} disabled={off} testId="brand-sub-color" onChange={(v) => sub({ color: v })} />
          <ColorField label={t("content.brandCard.f.accent")} value={s.accent} disabled={off} testId="brand-sub-accent" onChange={(v) => sub({ accent: v })} />
        </div>
        <div className="flex flex-wrap gap-x-4">
          <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={s.upper} disabled={off} data-testid="brand-upper" onChange={(e) => sub({ upper: e.target.checked })} />{t("content.brandCard.f.upper")}</label>
          <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={s.stroke} disabled={off} data-testid="brand-stroke" onChange={(e) => sub({ stroke: e.target.checked })} />{t("content.brandCard.f.stroke")}</label>
          <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={s.shadow} disabled={off} data-testid="brand-shadow" onChange={(e) => sub({ shadow: e.target.checked })} />{t("content.brandCard.f.shadow")}</label>
        </div>
      </Group>

      <Group title={t("content.brandCard.g.plaque")} hint={t("content.brandCard.g.plaqueHint")} testId="brand-g-plaque">
        <div className="grid grid-cols-2 gap-x-3">
          <ColorField label={t("content.brandCard.p.dark")} value={draft.video.plaque.dark} disabled={off} testId="brand-plaque-dark" onChange={(v) => plaque({ dark: v })} />
          <ColorField label={t("content.brandCard.p.light")} value={draft.video.plaque.light} disabled={off} testId="brand-plaque-light" onChange={(v) => plaque({ light: v })} />
          <ColorField label={t("content.brandCard.p.text")} value={draft.video.plaque.text} disabled={off} testId="brand-plaque-text" onChange={(v) => plaque({ text: v })} />
          <ColorField label={t("content.brandCard.p.accent")} value={draft.video.plaque.accent} disabled={off} testId="brand-plaque-accent" onChange={(v) => plaque({ accent: v })} />
        </div>
      </Group>

      <Group title={t("content.brandCard.g.music")} testId="brand-g-music">
        <label className="block text-sm"><span>{t("content.brandCard.m.mood")}</span>
          <input className="input mt-1" maxLength={200} value={draft.video.music.mood} disabled={off} data-testid="brand-mood" onChange={(e) => music({ mood: e.target.value })} /></label>
        <Slider label={t("content.brandCard.m.volume")} value={draft.video.music.volume} min={0} max={1} step={0.01} shown={`${Math.round(draft.video.music.volume * 100)}%`} disabled={off} testId="brand-volume" onChange={(v) => music({ volume: +v.toFixed(2) })} />
        <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={draft.video.music.duck} disabled={off} data-testid="brand-duck" onChange={(e) => music({ duck: e.target.checked })} />{t("content.brandCard.m.duck")}</label>
      </Group>

      <Group title={t("content.brandCard.g.frame")} testId="brand-g-frame">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("content.brandCard.g.frame")}>
          {ASPECTS.map((a) => (
            <button key={a} type="button" role="radio" aria-checked={draft.video.aspect === a} disabled={off} data-testid={`brand-aspect-${a}`}
              onClick={() => set((p) => ({ ...p, video: { ...p.video, aspect: a } }))}
              className={clsx("min-h-[40px] rounded-lg border px-3 text-sm font-semibold disabled:opacity-60", draft.video.aspect === a ? "border-primary bg-primary/5" : "border-line hover:bg-stone")}>{aspectLabel(a)}</button>
          ))}
        </div>
        <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={draft.video.fit === "blur"} disabled={off} data-testid="brand-fit"
          onChange={(e) => set((p) => ({ ...p, video: { ...p.video, fit: e.target.checked ? "blur" : "cover" } }))} />{t("content.brandCard.fr.blur")}</label>
      </Group>

      <Group title={t("content.brandCard.g.source")} testId="brand-g-source">
        <p className="text-xs text-muted" data-testid="brand-learned">
          {learned.status === "running" ? t("content.brandCard.learn.running")
            : hasLearned ? t("content.brandCard.learn.have", { label: learned.versions.find((v) => v.v === learned.applied)?.label ?? learned.versions[0]!.label })
              : t("content.brandCard.learn.none")}
        </p>
        {onLearn && canWrite && <button type="button" className="btn-ghost min-h-[40px]" disabled={learned.status === "running"} onClick={onLearn} data-testid="brand-learn">{t("content.brandCard.learn.go")}</button>}
        {!onLearn && <p className="text-xs text-muted">{t("content.brandCard.learn.where")} <a className="font-semibold text-primary underline" href={`/content/knowledge?business=${business}`}>{t("content.brandCard.learn.link")}</a></p>}
        {data.ownerSections.length > 0 && <p className="text-xs text-muted">{t("content.brandCard.ownerSections", { list: data.ownerSections.join(", ") })}</p>}
      </Group>

      {err && <p role="alert" className="text-sm font-semibold text-bad-text" data-testid="brand-error">{err}{state === "error" && !problem && <> <button type="button" className="underline" onClick={() => void commit()} data-testid="brand-retry-save">{t("content.brandCard.retry")}</button></>}</p>}
      {note && <p role="status" className="text-sm font-semibold text-ok-text" data-testid="brand-note">{note}</p>}

      <div className="sticky bottom-0 -mx-1 space-y-2 border-t border-line bg-white/95 px-1 pb-1 pt-2 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" aria-live="polite" className={clsx("min-h-[20px] text-xs font-semibold", problem ? "text-bad-text" : state === "saved" ? "text-ok-text" : "text-muted")} data-testid="brand-autosave" data-state={state}>{status}</p>
          <button type="button" className="btn-ghost ml-auto min-h-[40px]" disabled={!canWrite || undoCount === 0 || state === "saving" || busy !== null} onClick={undo} data-testid="brand-undo">{t("content.brandCard.undo")}</button>
          {confirmReset ? (
            <span className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label={t("content.brandCard.resetAsk")}>
              <span className="font-semibold">{t("content.brandCard.resetAsk")}</span>
              <button type="button" className="btn-primary min-h-[40px]" disabled={busy !== null} onClick={() => void reset()} data-testid="brand-reset-yes">{t("content.brandCard.resetYes")}</button>
              <button type="button" className="btn-quiet min-h-[40px]" onClick={() => setConfirmReset(false)}>{t("content.brandCard.resetNo")}</button>
            </span>
          ) : <button type="button" className="btn-ghost min-h-[40px]" disabled={!canWrite || busy !== null} onClick={() => setConfirmReset(true)} data-testid="brand-reset">{hasLearned ? t("content.brandCard.resetLearned") : t("content.brandCard.resetDefault")}</button>}
        </div>
        {mine === null ? (
          <button type="button" className="btn-quiet min-h-[40px]" onClick={() => setMine(`${brandName ?? draft.label}`.slice(0, 60))} data-testid="brand-mine">{t("content.brandCard.mine")}</button>
        ) : (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
            e.preventDefault();
            const n = mine.trim();
            if (!n) return;
            saveStyle(savedStyleOfPack(draft, n.slice(0, 60), business));
            setMine(null); setNote(t("content.brandCard.mineDone", { name: n }));
          }}>
            <input className="input !w-auto min-w-[180px] flex-1" value={mine} maxLength={60} autoFocus aria-label={t("content.brandCard.mineName")} onChange={(e) => setMine(e.target.value)} data-testid="brand-mine-name" />
            <button type="submit" className="btn-primary min-h-[40px]" data-testid="brand-mine-save">{t("content.brandCard.mineSave")}</button>
            <button type="button" className="btn-quiet min-h-[40px]" onClick={() => setMine(null)}>{t("content.brandCard.resetNo")}</button>
          </form>
        )}
      </div>
    </div>
  );
}

export type BrandCardProps = {
  business: Business; businessName?: string;
  /** the project's own frame: a still image, or the video (its first second) */
  frameUrl?: string | null; videoUrl?: string | null;
  /** words of the project (real text of the video); without them the preview shows a plain sample line */
  sample?: string;
  /** data already in hand (a render test); otherwise the card asks the server */
  initial?: BrandCardData;
  onSaved?: (pack: StylePack) => void;
  /** «Свернуть» */
  onClose: () => void;
  compact?: boolean;
};

/** The block that opens IN PLACE (under the chip / line that was tapped): loads the pack of the business and shows the editor. No window, nothing to confirm on close: edits are already saved. */
export function BrandStyleCard({ onClose, business, businessName, frameUrl, videoUrl, sample, initial, onSaved, compact }: BrandCardProps) {
  const [data, setData] = useState<BrandCardData | null>(initial ?? null);
  const [loadErr, setLoadErr] = useState("");
  const [rev, setRev] = useState(0);
  const load = useCallback(async () => {
    setLoadErr("");
    try { setData(await api<BrandCardData>(`/api/content/brand/style?business=${business}`)); }
    catch (e) { setLoadErr(errorMessage(e)); }
  }, [business]);
  useEffect(() => { if (!initial) { setData(null); void load(); } }, [initial, load, rev]);
  return (
    <section className="space-y-3 rounded-2xl border border-primary/30 bg-white p-3 shadow-sm" aria-label={t("content.brandCard.title", { name: businessName ?? "" }).trim()} data-testid="brand-inline">
      <div className="flex items-center gap-2">
        <h3 className="h2 min-w-0 flex-1 truncate">{t("content.brandCard.title", { name: businessName ?? "" }).trim()}</h3>
        <button type="button" className="btn-quiet min-h-[40px]" onClick={onClose} data-testid="brand-collapse">{t("content.brandCard.collapse")}</button>
      </div>
      {data ? <BrandStyleEditor key={`${business}-${rev}`} business={business} data={data} brandName={businessName ?? data.name} frameUrl={frameUrl} videoUrl={videoUrl}
        sample={sample?.trim() || t("content.brandCard.sample")} onSaved={onSaved} compact={compact} />
        : loadErr ? (
          <div role="alert" className="space-y-2 text-sm" data-testid="brand-load-error"><p className="font-semibold text-bad-text">{loadErr}</p>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setRev((x) => x + 1)}>{t("content.brandCard.retry")}</button></div>
        ) : <div className="space-y-3" aria-busy="true" data-testid="brand-loading">{[0, 1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-stone" />)}</div>}
    </section>
  );
}

/**
 * One place to open the card from: `const card = useBrandCard(); … card.show("polar") … {card.element}` — the block opens where `element` stands
 * (put it right under the chip / line). A second tap on the same opener folds it back. `scope` tells several places of one screen apart:
 * `card.show(b, "grid")` … `{card.at("grid", b)}`.
 */
export function useBrandCard(o: { businessName?: (b: Business) => string | undefined; frameUrl?: string | null; videoUrl?: string | null; sample?: string; onSaved?: (b: Business, pack: StylePack) => void; compact?: boolean } = {}) {
  const [cur, setCur] = useState<{ biz: Business; scope: string } | null>(null);
  const at = (scope: string, biz?: Business) => (cur && cur.scope === scope && (!biz || cur.biz === biz)
    ? <BrandStyleCard key={`${cur.biz}-${scope}`} onClose={() => setCur(null)} business={cur.biz} businessName={o.businessName?.(cur.biz)} frameUrl={o.frameUrl} videoUrl={o.videoUrl} sample={o.sample} compact={o.compact} onSaved={(p) => o.onSaved?.(cur.biz, p)} /> : null);
  return {
    show: (b: Business, scope = "") => setCur((c) => (c && c.biz === b && c.scope === scope ? null : { biz: b, scope })),
    close: () => setCur(null),
    at, element: at(""), open: cur !== null, biz: cur?.biz ?? null,
  };
}
