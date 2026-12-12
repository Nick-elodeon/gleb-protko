"use client";
/**
 * The slide editor inside «Правка» of the carousel workspace (SA carousel-layout-editor.tsx: `useLayoutEditor`, `EditorCanvas`, `TextPane`,
 * `LookPane`, `BackgroundPane`). The slide on the stage is the SAME `layoutToSvg` the exporter draws, with a drag handle over every
 * element; text, font, size, colour, opacity, position, hide / show, «на все слайды», background zoom and shift; undo / redo; drafts of
 * every slide kept in the tab (sessionStorage) and saved together as ONE new version (panel `saveLayers`: copy synced back, layers
 * checked: only the brand's fonts and pictures). Visual style: panel tokens.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { api, errorMessage, ApiError } from "@/lib/api-client";
import { t } from "@/i18n";
import {
  layoutToSvg, elementBox, imageCrop, canvasOf, hasProductCard, photoGradeCss, updateLayoutElement, fitCtaButton, moveLayoutElement, applyStyleToAllSlides,
  type SlideLayout, type LayoutElement,
} from "@/lib/content-core/carousel-layout";
import { layerLabel } from "./labels";

const HISTORY_LIMIT = 60;
const WEIGHTS = [400, 500, 600, 700, 800] as const;
const HEX = /^#[\da-f]{6}$/iu;

type View = {
  version: number;
  slides: { slide: number; layout: SlideLayout; backgroundUrl: string | null; alt: string }[];
  imageUrls: Record<string, string>;
  brand: { palette: string[] };
  fonts: { bundled: { family: string; dir: string; kind: string }[]; brand: { id: string; family: string; alias: string; weight: number; italic: boolean }[] };
  post: { business: string };
};
/** `rebase`: the person chose «open the latest version with my edits» after a conflict (SA keepAndReload). */
type Stored = { version: number; rebase?: boolean; layouts: Record<number, SlideLayout>; alts?: Record<number, string> };
const draftKey = (postId: string) => `gp-carousel-edit:${postId}`;
const ALT_MAX = 300;
/** Unsaved edits of this tab; a draft of another version is only used after an explicit «keep my edits» (SA readStoredDraft). */
function readDraft(postId: string, version: number): { layouts: Record<number, SlideLayout>; alts: Record<number, string> } {
  try {
    const raw = sessionStorage.getItem(draftKey(postId)); const v = raw ? JSON.parse(raw) as Stored : null;
    return v && (v.version === version || v.rebase) ? { layouts: v.layouts ?? {}, alts: v.alts ?? {} } : { layouts: {}, alts: {} };
  } catch { return { layouts: {}, alts: {} }; }
}
const clearDraft = (postId: string) => { try { sessionStorage.removeItem(draftKey(postId)); } catch { /* optional */ } };

function faces(v: View) {
  const bundled = v.fonts.bundled.map((f) => [400, 700].map((w) => `@font-face{font-family:'${f.family}';font-weight:${w};font-display:swap;src:url(/api/content/editor/fonts/file?dir=${f.dir}&w=${w})}`).join("")).join("");
  const own = v.fonts.brand.map((f) => `@font-face{font-family:'${f.alias}';font-weight:${f.weight >= 600 ? 700 : 400};font-style:${f.italic ? "italic" : "normal"};font-display:swap;src:url(/api/content/editor/fonts/file?brand=${f.id}&business=${v.post.business})}`).join("");
  return bundled + own;
}

function renderSvg(layout: SlideLayout, v: View, bg: string | null): { svg: string; fits: boolean } {
  const images = (id: string) => (v.imageUrls[id] ? { href: v.imageUrls[id]! } : id === "slide-background" && bg ? { href: bg } : undefined);
  try { return { svg: layoutToSvg(layout, undefined, images), fits: true }; } catch { return { svg: "", fits: false }; }
}

/** `enabled`: the workspace is in «Правка» (the view is loaded then, and again after every save). */
/** Screen pixels the pointer must travel before a press on a layer becomes a move (a click only selects). */
const DRAG_DEAD_PX = 4;

export function useLayoutEditor({ postId, version, slideIndex, enabled, onSaved }: { postId: string; version: number; slideIndex: number; enabled: boolean; onSaved: () => void }) {
  const [view, setView] = useState<View | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<SlideLayout[]>([]);
  const [alts, setAlts] = useState<string[]>([]);
  const [conflict, setConflict] = useState(false);
  const [past, setPast] = useState<SlideLayout[][]>([]);
  const [future, setFuture] = useState<SlideLayout[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>("headline");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [scale, setScale] = useState(0.4);
  /** a photo shown on the slide while the person chooses one (the slide photo picker); never part of the drafts */
  const [previewBg, setPreviewBg] = useState<string | null>(null);
  const [canvasNode, setCanvasNode] = useState<HTMLDivElement | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; last: SlideLayout[]; id: string; started: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const v = await api<View>(`/api/content/editor/${postId}`);
      setView(v); setLoadError(null);
      const kept = readDraft(postId, v.version);
      setDrafts(v.slides.map((s, i) => kept.layouts[i] ?? s.layout)); setAlts(v.slides.map((s, i) => kept.alts[i] ?? s.alt)); setPast([]); setFuture([]); setConflict(false);
      if (Object.keys(kept.layouts).length || Object.keys(kept.alts).length) setMessage({ kind: "ok", text: t("content.le.draftRestored") });
    } catch (e) { setLoadError(errorMessage(e)); }
  }, [postId]);
  useEffect(() => { if (enabled && (!view || view.version !== version)) void load(); }, [enabled, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const [shown, setShown] = useState(slideIndex);
  if (shown !== slideIndex) { setShown(slideIndex); setSelectedId("headline"); }

  const original = useMemo(() => view?.slides.map((s) => s.layout) ?? [], [view]);
  const originalAlts = useMemo(() => view?.slides.map((s) => s.alt) ?? [], [view]);
  const altChanged = useCallback((i: number) => Boolean(alts[i]?.trim()) && alts[i]!.trim() !== (originalAlts[i] ?? ""), [alts, originalAlts]);
  const layout = drafts[slideIndex];
  const bg = previewBg ?? view?.slides[slideIndex]?.backgroundUrl ?? null;
  const rendered = useMemo(() => (layout && view ? renderSvg(layout, view, bg) : { svg: "", fits: true }), [layout, view, bg]);
  const [lastFit, setLastFit] = useState("");
  if (rendered.fits && rendered.svg && rendered.svg !== lastFit) setLastFit(rendered.svg);
  const layoutChanged = useCallback((i: number) => Boolean(original[i]) && JSON.stringify(drafts[i]) !== JSON.stringify(original[i]), [drafts, original]);
  const dirty = useMemo(() => drafts.flatMap((_, i) => (layoutChanged(i) || altChanged(i) ? [i] : [])), [drafts, layoutChanged, altChanged]);
  const errors = useMemo(() => (view ? dirty.filter((i) => !renderSvg(drafts[i]!, view, view.slides[i]?.backgroundUrl ?? null).fits) : []), [dirty, drafts, view]);
  useEffect(() => {
    if (!view) return;
    if (!dirty.length) { clearDraft(postId); return; }
    const stored: Stored = { version: view.version, layouts: Object.fromEntries(dirty.filter(layoutChanged).map((i) => [i, drafts[i]!])), alts: Object.fromEntries(dirty.filter(altChanged).map((i) => [i, alts[i]!])) };
    try { sessionStorage.setItem(draftKey(postId), JSON.stringify(stored)); } catch { /* optional */ }
  }, [dirty, drafts, alts, view, postId, layoutChanged, altChanged]);
  /** SA TextPane: the slide's alt text (screen readers, search; goes with the published post and the ZIP). */
  const setAlt = (v: string) => { setAlts((a) => a.map((x, i) => (i === slideIndex ? v.slice(0, ALT_MAX) : x))); setMessage(null); };
  /** After a conflict: open the latest version and keep my edits on top of it (SA keepAndReload). */
  const keepAndReload = () => {
    try { const raw = sessionStorage.getItem(draftKey(postId)); if (raw) sessionStorage.setItem(draftKey(postId), JSON.stringify({ ...JSON.parse(raw) as Stored, rebase: true })); } catch { /* optional */ }
    setConflict(false); setMessage(null); onSaved();
  };
  const selected = layout?.elements.find((e) => e.id === selectedId) ?? null;

  const commit = useCallback((next: SlideLayout[]) => { setPast((h) => [...h.slice(-(HISTORY_LIMIT - 1)), drafts]); setFuture([]); setDrafts(next); setMessage(null); }, [drafts]);
  const patchLayout = (next: SlideLayout) => commit(drafts.map((d, i) => (i === slideIndex ? next : d)));
  const patchElement = (id: string, patch: Record<string, unknown>) => {
    if (!layout) return;
    try { const next = updateLayoutElement(layout, id, patch); patchLayout(id === "cta-label" && ("text" in patch || "fontSize" in patch) ? fitCtaButton(next) : next); } catch { /* unknown element */ }
  };
  const patchSelected = (patch: Record<string, unknown>) => { if (selectedId) patchElement(selectedId, patch); };
  const undo = () => { const prev = past.at(-1); if (!prev) return; setFuture((f) => [drafts, ...f]); setDrafts(prev); setPast((h) => h.slice(0, -1)); };
  const redo = () => { const next = future[0]; if (!next) return; setPast((h) => [...h, drafts]); setDrafts(next); setFuture((f) => f.slice(1)); };
  const resetSlide = () => { if (original[slideIndex]) patchLayout(original[slideIndex]!); setAlts((a) => a.map((x, i) => (i === slideIndex ? originalAlts[i] ?? "" : x))); };
  const resetAll = () => { setDrafts(original); setAlts(originalAlts); setPast([]); setFuture([]); clearDraft(postId); };
  const applyAll = () => { if (selectedId && layout) commit(applyStyleToAllSlides(drafts, layout, selectedId)); };
  const nudgeSize = (delta: number) => {
    const el = selected;
    if (!el || el.kind !== "text") return;
    const size = Math.max(14, Math.min(140, Math.round(el.fontSize + delta)));
    patchSelected({ fontSize: size, ...(el.lineHeight ? { lineHeight: Math.round((size * el.lineHeight) / el.fontSize) } : {}) });
  };
  useEffect(() => {
    const node = canvasNode;
    if (!node || !layout) return;
    const w = canvasOf(layout).width;
    const update = () => setScale(node.clientWidth / w || 0.4);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update); ro.observe(node);
    return () => ro.disconnect();
  }, [canvasNode, layout]);

  /** SA: arrows move the chosen layer (Shift — by 10 px), Ctrl/⌘+Z / Shift+Z undo and redo. Returns true when the key was taken. */
  const onKey = (e: KeyboardEvent | React.KeyboardEvent): boolean => {
    const el = e.target as HTMLElement;
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) && !(el instanceof HTMLInputElement && ["range", "color"].includes(el.type));
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return true; }
    const step = e.shiftKey ? 10 : 2;
    const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!typing && selectedId && layout && delta[e.key] && el.dataset.slot !== "range") {
      e.preventDefault();
      try { patchLayout(moveLayoutElement(layout, selectedId, ...delta[e.key]!)); } catch { /* not movable */ }
      return true;
    }
    return false;
  };
  // A click is not a move: the drag only begins after the pointer travels DRAG_DEAD_PX on screen, and only then does it
  // enter the undo history (a plain click or a jittery tap used to shift the element by 1 px and mark the slide unsaved).
  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, id: string) => {
    setSelectedId(id);
    drag.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, last: drafts, id, started: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const s = drag.current;
    if (!s || s.pointerId !== e.pointerId) return;
    if (!s.started && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_DEAD_PX) return;
    const dx = (e.clientX - s.x) / scale, dy = (e.clientY - s.y) / scale;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    try {
      const next = s.last.map((l, i) => (i === slideIndex ? moveLayoutElement(l, s.id, dx, dy) : l));
      if (!s.started) { setPast((h) => [...h.slice(-(HISTORY_LIMIT - 1)), s.last]); setFuture([]); }
      drag.current = { ...s, x: e.clientX, y: e.clientY, last: next, started: true };
      setDrafts(next);
    } catch { /* not movable */ }
  };
  const endDrag = (e: React.PointerEvent<HTMLButtonElement>) => { if (drag.current?.pointerId === e.pointerId) drag.current = null; };

  /** All changed slides at once: ONE new version. */
  const save = async (): Promise<boolean> => {
    if (saving || !dirty.length || errors.length) return false;
    setSaving(true); setMessage(null); setConflict(false);
    // SA save: the base version goes with the edits; another tab / the AI saved meanwhile → 409, the edits stay here
    const slides = dirty.map((i) => ({ slide: i + 1, ...(layoutChanged(i) ? { layout: drafts[i] } : {}), ...(altChanged(i) ? { alt: alts[i]!.trim() } : {}) }));
    try {
      await api(`/api/content/editor/${postId}`, { method: "POST", body: { action: "save", version: view?.version, slides } });
      clearDraft(postId); setMessage({ kind: "ok", text: t("content.le.saved") }); onSaved(); return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === "version_conflict") setConflict(true);
      setMessage({ kind: "error", text: errorMessage(e) }); return false;
    }
    finally { setSaving(false); }
  };

  const palette = useMemo(() => {
    const colors = new Set<string>((view?.brand.palette ?? []).map((c) => c.toUpperCase()));
    for (const d of drafts) for (const e of d.elements) if ("fill" in e && e.fill && HEX.test(e.fill)) colors.add(e.fill.toUpperCase());
    colors.add("#FFFFFF"); colors.add("#111111");
    return [...colors].slice(0, 10);
  }, [drafts, view]);
  const fontOptions = useMemo(() => view ? [...view.fonts.brand.map((f) => ({ value: f.alias, label: f.family, own: true })), ...view.fonts.bundled.map((f) => ({ value: f.family, label: f.family, own: false, kind: f.kind }))] : [], [view]);

  return {
    view, loadError, layout, drafts, slideIndex, alt: alts[slideIndex] ?? "", setAlt, conflict, keepAndReload, selectedId, setSelectedId, selected, dirty, errors, saving, message, save, undo, redo, canUndo: past.length > 0, canRedo: future.length > 0,
    resetSlide, resetAll, applyAll, nudgeSize, patchSelected, patchElement, patchLayout, palette, fontOptions, backgroundUrl: bg, setPreviewBg,
    canvasRef: setCanvasNode, rendered, lastFit, startDrag, moveDrag, endDrag, onKey, faces: view ? faces(view) : "",
  };
}
export type LayoutEditor = ReturnType<typeof useLayoutEditor>;

/** The background picture cropped by the same `imageCrop` the export uses (render.ts backgroundCanvas): the editor shows the exported pixels. */
function SlideBackground({ src, background, size }: { src: string; background: SlideLayout["background"]; size: { width: number; height: number } }) {
  const [natural, setNatural] = useState<{ width: number; height: number }>();
  const crop = natural ? imageCrop(natural, size, "cover", background.zoom, background.focusX, background.focusY) : undefined;
  return (
    <img src={src} alt="" draggable={false} onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} className="pointer-events-none absolute max-w-none select-none"
      style={crop ? { left: `${(crop.x / size.width) * 100}%`, top: `${(crop.y / size.height) * 100}%`, width: `${(crop.width / size.width) * 100}%`, height: `${(crop.height / size.height) * 100}%`, filter: photoGradeCss(background.grade, background.gradeTint) } : { opacity: 0, width: "100%", height: "100%" }} />
  );
}

/** The editable slide: the same SVG the server renders, with a drag handle over every element (SA EditorCanvas). */
export function EditorCanvas({ ed, onPick }: { ed: LayoutEditor; onPick?: () => void }) {
  const { layout } = ed;
  if (!layout) return <div className="grid aspect-[4/5] w-full place-items-center rounded-2xl bg-stone-2 text-sm text-muted" role="status">{ed.loadError ?? t("content.le.loading")}</div>;
  const size = canvasOf(layout);
  const background = layout.background;
  const visible = layout.elements.filter((e) => e.kind !== "shade");
  return (
    <div ref={ed.canvasRef} role="group" aria-label={t("content.le.canvas", { n: ed.slideIndex + 1 })} className="relative w-full overflow-hidden rounded-2xl bg-[#1E2022]" style={{ aspectRatio: `${size.width} / ${size.height}`, touchAction: "none" }} data-testid="le-canvas">
      <style>{ed.faces}</style>
      {ed.backgroundUrl && !hasProductCard(layout) && <SlideBackground src={ed.backgroundUrl} background={background} size={size} />}
      <div className="pointer-events-none absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: ed.rendered.fits ? ed.rendered.svg : ed.lastFit }} />
      {!ed.rendered.fits && <p role="alert" className="absolute inset-x-3 top-3 rounded-lg bg-white p-3 text-sm text-ink shadow">{t("content.le.doesNotFit")}</p>}
      {visible.map((e) => {
        const box = elementBox(e, size);
        const active = e.id === ed.selectedId;
        return (
          <button key={e.id} type="button" aria-label={`${layerLabel(e)}${e.hidden ? ` (${t("content.le.hidden")})` : ""}`} aria-pressed={active} data-layer={e.id}
            onClick={() => { ed.setSelectedId(e.id); onPick?.(); }} onPointerDown={(ev) => ed.startDrag(ev, e.id)} onPointerMove={ed.moveDrag} onPointerUp={ed.endDrag} onPointerCancel={ed.endDrag}
            className={clsx("absolute cursor-move rounded-sm bg-transparent p-0", active ? "outline-2 outline-dashed outline-[#7fb2ff]" : "outline-0 hover:outline-1 hover:outline-dashed hover:outline-white/70", e.hidden && "opacity-30")}
            style={{ left: `${(box.x / size.width) * 100}%`, top: `${(box.y / size.height) * 100}%`, width: `${(Math.max(box.width, 24) / size.width) * 100}%`, height: `${(Math.max(box.height, 24) / size.height) * 100}%`, touchAction: "none" }} />
        );
      })}
    </div>
  );
}

const area = "input resize-y";
/** Tab «Текст»: the two texts people change most, applied locally without a model (SA TextPane). */
export function TextPane({ ed }: { ed: LayoutEditor }) {
  const field = (id: string, label: string, rows: number, max: number) => {
    const el = ed.layout?.elements.find((x) => x.id === id);
    if (!el || el.kind !== "text") return null;
    return (
      <div className="space-y-1">
        <label className="label" htmlFor={`le-${id}`}>{label}</label>
        <textarea id={`le-${id}`} rows={rows} maxLength={max} value={el.text} onChange={(e) => ed.patchElement(id, { text: e.target.value })} className={area} />
        <span className="block text-right text-xs text-muted">{el.text.length}/{max}</span>
      </div>
    );
  };
  return (
    <section className="space-y-3" role="tabpanel" data-testid="le-text">
      <p className="rounded-xl bg-ok/10 px-3 py-2 text-sm">{t("content.le.textNote")}</p>
      {field("headline", t("content.cw.headline"), 2, 180)}
      {field("body", t("content.cw.body"), 3, 1200)}
      <div className="space-y-1">
        <label className="label" htmlFor="le-alt">{t("content.le.alt")}</label>
        <textarea id="le-alt" rows={3} maxLength={ALT_MAX} value={ed.alt} onChange={(e) => ed.setAlt(e.target.value)} className={area} data-testid="le-alt" />
        <span className="flex justify-between gap-2 text-xs text-muted"><span>{t("content.le.altNote")}</span><span>{ed.alt.length}/{ALT_MAX}</span></span>
      </div>
    </section>
  );
}

/** Tab «Оформление»: layer, font, size, colour; the rest under «Ещё свойства слоя» (SA LookPane + ElementFields). */
export function LookPane({ ed }: { ed: LayoutEditor }) {
  if (!ed.layout) return null;
  return (
    <section className="space-y-4" role="tabpanel" data-testid="le-look">
      <div>
        <span className="label">{t("content.le.layer")}</span>
        <div role="group" aria-label={t("content.le.elements")} className="flex flex-wrap gap-1.5">
          {ed.layout.elements.filter((e) => e.kind !== "shade").map((e) => (
            <button key={e.id} type="button" aria-pressed={e.id === ed.selectedId} onClick={() => ed.setSelectedId(e.id)}
              className={clsx("chip border px-2.5 py-1 text-xs", e.id === ed.selectedId ? "border-primary bg-primary/10 text-primary" : "border-line bg-white")}>{layerLabel(e)}{e.hidden ? ` · ${t("content.le.hidden")}` : ""}</button>
          ))}
        </div>
      </div>
      {ed.selected ? <ElementFields ed={ed} element={ed.selected} /> : <p className="text-sm text-muted">{t("content.le.none")}</p>}
    </section>
  );
}

/** Tab «Фон»: the picture's zoom and shift (SA BackgroundPane). */
export function BackgroundPane({ ed }: { ed: LayoutEditor }) {
  if (!ed.layout) return null;
  const layout = ed.layout, b = layout.background;
  const set = (patch: Partial<SlideLayout["background"]>) => ed.patchLayout({ ...layout, background: { ...b, ...patch } });
  return (
    <div className="space-y-3" data-testid="le-bg">
      {ed.backgroundUrl ? (
        <>
          <Range id="bg-zoom" label={t("content.le.zoom")} min={1} max={3} step={0.05} value={b.zoom} onChange={(v) => set({ zoom: v })} />
          <details className="border-t border-line pt-2"><summary className="cursor-pointer text-sm font-semibold">{t("content.le.shift")}</summary>
            <div className="mt-2 space-y-2">
              <Range id="bg-x" label={t("content.le.focusX")} min={0} max={1} step={0.01} value={b.focusX} onChange={(v) => set({ focusX: v })} />
              <Range id="bg-y" label={t("content.le.focusY")} min={0} max={1} step={0.01} value={b.focusY} onChange={(v) => set({ focusY: v })} />
            </div>
          </details>
        </>
      ) : <p className="text-sm text-muted">{t("content.le.noBackground")}</p>}
    </div>
  );
}

function Range({ id, label, min, max, step, value, onChange }: { id: string; label: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void }) {
  return (
    <label htmlFor={id} className="grid gap-1 text-sm">
      <span className="flex justify-between"><span>{label}</span><span className="text-muted tabular-nums">{Math.round(value * 100) / 100}</span></span>
      <input id={id} data-slot="range" type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-11 w-full accent-[var(--color-primary,#2F80ED)]" />
    </label>
  );
}

function ElementFields({ ed, element }: { ed: LayoutEditor; element: LayoutElement }) {
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const canvas = ed.layout ? canvasOf(ed.layout) : { width: 1080, height: 1350 };
  const onPatch = ed.patchSelected;
  if (element.kind === "shade") return null;
  const fill = "fill" in element ? (element.fill as string | undefined) : undefined;
  const hex = hexDraft ?? fill ?? "";
  const pos = element.kind === "circle" ? { x: element.cx, y: element.cy, keys: ["cx", "cy"] as const } : { x: (element as { x: number }).x, y: (element as { y: number }).y, keys: ["x", "y"] as const };
  const num = (id: string, label: string, value: number, key: string, min: number, max: number) => (
    <label htmlFor={id} className="grid gap-1 text-sm">{label}
      <input id={id} className="input" type="number" inputMode="numeric" min={min} max={max} value={Math.round(value)} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) onPatch({ [key]: Math.max(min, Math.min(max, n)) }); }} />
    </label>
  );
  const family = element.kind === "text" ? (element.fontFamily ?? "").split(",")[0]!.trim().replace(/^['"]|['"]$/gu, "") : "";
  return (
    <div className="space-y-4" role="group" aria-label={t("content.le.inspector")}>
      {element.kind === "text" && element.id !== "headline" && element.id !== "body" && (
        <label className="grid gap-1 text-sm font-semibold">{t("content.le.text")}<textarea className={area} rows={element.wrapWidth ? 3 : 1} maxLength={1200} value={element.text} onChange={(e) => onPatch({ text: e.target.value })} /></label>
      )}
      {element.kind === "text" && (
        <label htmlFor="le-font" className="grid gap-1 text-sm font-semibold">{t("content.le.font")}
          <select id="le-font" className="input" value={ed.fontOptions.some((f) => f.value === family) ? family : ""} onChange={(e) => {
            const f = ed.fontOptions.find((x) => x.value === e.target.value);
            onPatch({ fontFamily: f ? `${f.value}, ${(f as { kind?: string }).kind === "serif" ? "serif" : "sans-serif"}` : "Arial, sans-serif" });
          }}>
            <option value="">{t("content.le.fontDefault")}</option>
            {ed.fontOptions.some((f) => f.own) && <optgroup label={t("content.le.fontMine")}>{ed.fontOptions.filter((f) => f.own).map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</optgroup>}
            <optgroup label={t("content.le.fontFree")}>{ed.fontOptions.filter((f) => !f.own).map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</optgroup>
          </select>
        </label>
      )}
      {element.kind === "text" && <Range id="le-size" label={t("content.le.size")} min={14} max={140} step={1} value={element.fontSize} onChange={(v) => onPatch({ fontSize: v, ...(element.lineHeight ? { lineHeight: Math.round((v * element.lineHeight) / element.fontSize) } : {}) })} />}
      {fill && (
        <div className="space-y-1.5" role="group" aria-label={t("content.le.color")}>
          <span className="text-sm font-semibold">{t("content.le.color")}</span>
          <div className="flex flex-wrap items-center gap-2">
            {ed.palette.map((c) => <button key={c} type="button" aria-label={c} aria-pressed={c.toLowerCase() === fill.toLowerCase()} onClick={() => onPatch({ fill: c })} className={clsx("h-9 w-9 rounded-full border border-line", c.toLowerCase() === fill.toLowerCase() && "ring-2 ring-primary ring-offset-2")} style={{ background: c }} />)}
            <input type="color" aria-label={t("content.le.color")} value={HEX.test(fill) ? fill.toLowerCase() : "#ffffff"} onChange={(e) => onPatch({ fill: e.target.value.toUpperCase() })} className="h-9 w-9 cursor-pointer rounded-full border border-line bg-transparent p-0" />
          </div>
        </div>
      )}
      <details className="border-t border-line pt-2">
        <summary className="cursor-pointer text-sm font-semibold">{t("content.le.moreProps")}</summary>
        <div className="mt-3 space-y-3">
          {element.kind === "text" && (
            <label htmlFor="le-weight" className="grid gap-1 text-sm">{t("content.le.weight")}
              <select id="le-weight" className="input" value={String(element.weight)} onChange={(e) => onPatch({ weight: Number(e.target.value) })}>
                {[...new Set([...WEIGHTS, element.weight])].sort((a, b) => a - b).map((w) => <option key={w} value={w}>{w}</option>)}
              </select>
            </label>
          )}
          {fill && <label htmlFor="le-hex" className="grid gap-1 text-sm">HEX<input id="le-hex" className="input" value={hex} maxLength={7} spellCheck={false} aria-invalid={!HEX.test(hex)} onBlur={() => setHexDraft(null)} onChange={(e) => { setHexDraft(e.target.value); if (HEX.test(e.target.value)) { onPatch({ fill: e.target.value.toUpperCase() }); setHexDraft(null); } }} /></label>}
          <Range id="le-opacity" label={t("content.le.opacity")} min={0} max={1} step={0.05} value={(element as { opacity?: number }).opacity ?? 1} onChange={(v) => onPatch({ opacity: v })} />
          {element.kind === "logo" && <div className="grid grid-cols-2 gap-3">{num("le-w", t("content.le.width"), element.width, "width", 40, canvas.width)}{num("le-h", t("content.le.height"), element.height, "height", 20, Math.min(400, canvas.height))}</div>}
          <div className="grid grid-cols-2 gap-3">{num("le-x", "X", pos.x, pos.keys[0], -200, canvas.width + 200)}{num("le-y", "Y", pos.y, pos.keys[1], -200, canvas.height + 200)}</div>
          <p className="text-xs text-muted">{t("content.le.hint")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => onPatch({ hidden: !element.hidden })}>{element.hidden ? t("content.le.show") : t("content.le.hide")}</button>
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={ed.applyAll}>{t("content.le.applyAll")}</button>
          </div>
        </div>
      </details>
    </div>
  );
}
