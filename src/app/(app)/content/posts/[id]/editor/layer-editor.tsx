"use client";
/** Layer editor (package C, rows 23–28): text, photos, shapes, order, snap, undo/redo, versions. Preview = the same `layoutToSvg` the exporter uses. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { useConfirm } from "@/components/ui/confirm";
import { t } from "@/i18n";
import { layoutToSvg, elementBox, imageCrop, canvasOf, type SlideLayout, type LayoutElement } from "@/lib/content-core/carousel-layout";
import { lintSlideLayouts } from "@/lib/content-core/slide-lint";
import { contrastRatio } from "@/lib/content-core/carousel-theme";
import {
  addText, addRect, addCircle, addImage, removeElement, duplicateElement, reorder, setElement, setBackground, alignElement, moveSnapped, applyStyleToAllSlides,
  historyOf, live, commit, edit, undo, redo, canUndo, canRedo, SAFE_MARGIN, type Guide, type Stack, type Align,
} from "@/lib/content/editor/layout-ops";
import { LINT_TEXT } from "@/lib/content/editor/lint-labels";
import { issueText } from "@/lib/content/editor/element-name";
import type { EditorView } from "@/lib/content/editor/view";

type View = Omit<EditorView, "versions"> & { versions: (Omit<EditorView["versions"][number], "createdAt"> & { createdAt: string })[]; regen: { can: boolean; reason?: string; perPostLeft: number | null; todayLeft: number } | null; ratings: { slide: number; sentiment: string }[] };
type Deck = SlideLayout[];
const REASONS: [string, string][] = [["hard-to-read", "Плохо читается"], ["stripes", "Полосы или рамки"], ["stock-look", "Как «сток»"], ["product-distorted", "Товар искажён"], ["too-much-text", "Много текста"], ["wrong-colours", "Не те цвета"], ["dull", "Скучно"], ["wrong-font", "Не тот шрифт"], ["overlap", "Наезжают элементы"]];
const KIND_LABEL: Record<string, string> = { text: "Текст", rect: "Фигура", circle: "Круг", image: "Фото", logo: "Логотип", product: "Карточка товара", shade: "Затемнение" };
const SRC: Record<string, string> = { ai: "ИИ", edit: "Правка", manual: "Вручную", revert: "Возврат" };
const layerName = (e: LayoutElement) => (e.kind === "text" ? (e.text.replace(/\s+/gu, " ").slice(0, 26) || "Текст") : KIND_LABEL[e.kind] ?? e.kind);
const btn = "inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink hover:bg-bg disabled:opacity-40";
const field = "min-h-[44px] w-full rounded-lg border border-line bg-white px-3 text-sm";

function faces(v: View) {
  const bundled = v.fonts.bundled.map((f) => [400, 700].map((w) => `@font-face{font-family:'${f.family}';font-weight:${w};font-display:swap;src:url(/api/content/editor/fonts/file?dir=${f.dir}&w=${w})}`).join("")).join("");
  const own = v.fonts.brand.map((f) => `@font-face{font-family:'${f.alias}';font-weight:${f.weight >= 600 ? 700 : 400};font-style:${f.italic ? "italic" : "normal"};font-display:swap;src:url(/api/content/editor/fonts/file?brand=${f.id}&business=${v.post.business})}`).join("");
  return bundled + own;
}

export function LayerEditor({ postId }: { postId: string }) {
  const [v, setV] = useState<View | null>(null);
  const [h, setH] = useState(() => historyOf<Deck>([]));
  const [si, setSi] = useState(0);
  const [eid, setEid] = useState<string | null>(null);
  const [snap, setSnap] = useState(true);
  const [grid, setGrid] = useState(false);
  const [safe, setSafe] = useState(false);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ask, dialog } = useConfirm();
  const [msg, setMsg] = useState<string | null>(null);
  const [exact, setExact] = useState<string | null>(null);
  const [cmp, setCmp] = useState<number | null>(null);
  const [natural, setNatural] = useState<Record<string, { w: number; h: number }>>({});
  const [rate, setRate] = useState<{ sentiment: "good" | "bad" | null; reasons: string[]; comment: string }>({ sentiment: null, reasons: [], comment: "" });
  const [panel, setPanel] = useState<"props" | "layers" | "versions" | "photos" | "learn">("props");
  const svgRef = useRef<SVGSVGElement>(null);
  const gesture = useRef<{ base: Deck; id: string; sx: number; sy: number; mode: "move" | "resize"; last: Deck } | null>(null);
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyBase = useRef<Deck | null>(null);
  const original = useRef<Deck>([]);

  const load = useCallback(async (keepSlide = true) => {
    try {
      const d = await api<View>(`/api/content/editor/${postId}?regen=${si + 1}`);
      setV(d); original.current = d.slides.map((s) => s.layout); setH(historyOf<Deck>(d.slides.map((s) => s.layout)));
      if (!keepSlide) setSi(0);
      setEid(null); setErr(null);
    } catch (e) { setErr(errorMessage(e)); }
  }, [postId, si]);
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const deck = h.present;
  const layout = deck[si];
  const dirty = useMemo(() => deck.map((l, i) => JSON.stringify(l) !== JSON.stringify(original.current[i])), [deck, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const anyDirty = dirty.some(Boolean);
  const sel = layout?.elements.find((e) => e.id === eid) ?? null;
  const slide = v?.slides[si];

  // keep the exact preview honest: any edit hides it
  useEffect(() => { setExact(null); }, [deck, si]);
  useEffect(() => { if (v) api<{ regen: View["regen"] }>(`/api/content/editor/${postId}?regen=${si + 1}`).then((r) => setV((x) => (x ? { ...x, regen: r.regen } : x))).catch(() => undefined); }, [si]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const u = slide?.backgroundUrl; if (u && !natural[u]) { const im = new Image(); im.onload = () => setNatural((n) => ({ ...n, [u]: { w: im.naturalWidth, h: im.naturalHeight } })); im.src = u; } }, [slide?.backgroundUrl, natural]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (anyDirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);

  const setLayout = (next: SlideLayout, record = true) => { const d = deck.map((l, i) => (i === si ? next : l)); setH(record ? edit(h, d) : live(h, d)); };
  const guard = (fn: () => void) => { try { fn(); setErr(null); } catch (e) { setErr(e instanceof Error && /60/.test(e.message) ? e.message : "Так сделать нельзя: проверьте значения."); } };

  const svgInner = useMemo(() => {
    if (!layout) return "";
    try {
      const images = (id: string) => (v?.imageUrls[id] ? { href: v.imageUrls[id]! } : id === "slide-background" && slide?.backgroundUrl ? { href: slide.backgroundUrl } : undefined);
      return layoutToSvg(layout, undefined, images).replace(/^<svg[^>]*>/u, "").replace(/<\/svg>$/u, "");
    } catch { return ""; }
  }, [layout, v, slide?.backgroundUrl]);

  const size = layout ? canvasOf(layout) : { width: 1080, height: 1350 };
  const bgNat = slide?.backgroundUrl ? natural[slide.backgroundUrl] : undefined;
  const bgBox = layout && bgNat && !layout.elements.some((e) => e.kind === "product" && !e.hidden)
    ? imageCrop({ width: bgNat.w, height: bgNat.h }, size, "cover", layout.background.zoom, layout.background.focusX, layout.background.focusY) : null;

  const toSlide = (ev: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((ev.clientX - r.left) / r.width) * size.width, y: ((ev.clientY - r.top) / r.height) * size.height };
  };
  function down(e: React.PointerEvent, id: string, mode: "move" | "resize") {
    if (!layout || v?.post.locked) return;
    e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setEid(id);
    const p = toSlide(e);
    gesture.current = { base: deck, id, sx: p.x, sy: p.y, mode, last: deck };
  }
  function move(e: React.PointerEvent) {
    const g = gesture.current; if (!g || !layout) return;
    const p = toSlide(e); const dx = p.x - g.sx, dy = p.y - g.sy;
    const base = g.base[si]!;
    let next: SlideLayout, gl: Guide[] = [];
    if (g.mode === "move") { const r = moveSnapped(base, g.id, Math.round(dx), Math.round(dy), { enabled: snap, grid: grid ? 54 : null, threshold: 10 }); next = r.layout; gl = r.guides; }
    else {
      const el = base.elements.find((x) => x.id === g.id)!;
      try {
        if (el.kind === "circle") next = setElement(base, g.id, { r: Math.max(8, Math.round(el.r + Math.max(dx, dy))) });
        else if (el.kind === "text") next = setElement(base, g.id, { fontSize: Math.max(12, Math.min(300, Math.round(el.fontSize * (1 + dx / 400)))), ...(el.lineHeight ? { lineHeight: Math.round(el.lineHeight * (1 + dx / 400)) } : {}) });
        else if ("width" in el) next = setElement(base, g.id, { width: Math.max(16, Math.round(el.width + dx)), height: Math.max(16, Math.round(el.height + dy)) });
        else return;
      } catch { return; }
    }
    setGuides(gl);
    const d = g.base.map((l, i) => (i === si ? next : l)); g.last = d; setH((x) => live(x, d));
  }
  function up() {
    const g = gesture.current; if (!g) return;
    gesture.current = null; setGuides([]);
    setH((x) => commit(x, g.base, g.last));
  }

  function onKey(e: React.KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/u.test(t.tagName)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); setH(e.shiftKey ? redo(h) : undo(h)); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); setH(redo(h)); return; }
    if (!layout || !sel) { if (e.key === "Tab" && layout) { /* default */ } return; }
    if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); guard(() => { const r = duplicateElement(layout, sel.id); setLayout(r.layout); setEid(r.id); }); return; }
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); guard(() => { setLayout(removeElement(layout, sel.id)); setEid(null); }); return; }
    if (e.key === "Escape") { setEid(null); return; }
    const step = e.shiftKey ? 10 : 1;
    const d = e.key === "ArrowLeft" ? [-step, 0] : e.key === "ArrowRight" ? [step, 0] : e.key === "ArrowUp" ? [0, -step] : e.key === "ArrowDown" ? [0, step] : null;
    if (!d) return;
    e.preventDefault();
    if (!keyBase.current) keyBase.current = deck;
    const next = moveSnapped(layout, sel.id, d[0]!, d[1]!, { enabled: false }).layout;
    const nd = deck.map((l, i) => (i === si ? next : l)); setH((x) => live(x, nd));
    if (keyTimer.current) clearTimeout(keyTimer.current);
    keyTimer.current = setTimeout(() => { const b = keyBase.current!; keyBase.current = null; setH((x) => commit(x, b, x.present)); }, 500);
  }

  async function post(body: Record<string, unknown>) { return api<Record<string, unknown>>(`/api/content/editor/${postId}`, { method: "POST", body }); }
  async function save() {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const slides = deck.map((l, i) => ({ slide: i + 1, layout: l })).filter((_, i) => dirty[i]);
      const r = await post({ action: "save", slides, ...(v ? { version: v.version } : {}) }) as { unchanged?: boolean; version?: number };
      setMsg(r.unchanged ? "Изменений нет." : `Сохранено: версия ${r.version}`);
      await load();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  async function showExact() {
    if (!layout) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/content/editor/${postId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "preview", slide: si + 1, layout }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Не удалось показать");
      setExact(URL.createObjectURL(await res.blob()));
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  async function act(body: Record<string, unknown>, ok: string, after = true) {
    setBusy(true); setErr(null); setMsg(null);
    try { await post(body); setMsg(ok); if (after) await load(); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  async function upload(files: FileList | null) {
    if (!files?.length || !v) return;
    setBusy(true); setErr(null);
    try {
      const fd = new FormData(); fd.append("business", v.post.business); Array.from(files).forEach((f) => fd.append("file", f));
      const res = await fetch("/api/content/editor/photos", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok && !j.photos?.length) throw new Error(j.errors?.[0]?.error ?? j.error ?? "Не удалось загрузить");
      if (j.errors?.length) setErr(j.errors.map((x: { name: string; error: string }) => `${x.name}: ${x.error}`).join(" "));
      const list = await api<{ photos: View["photos"] }>(`/api/content/editor/photos?business=${v.post.business}`);
      setV({ ...v, photos: list.photos, imageUrls: { ...v.imageUrls, ...Object.fromEntries(list.photos.map((p) => [p.id.replace(/-/gu, ""), p.url])) } });
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }

  const lint = useMemo(() => (layout && v ? lintSlideLayouts([layout], { brandColors: v.brand.palette }).filter((i) => i.rule !== "COUNTER_SEQUENCE") : []), [layout, v]);
  const lowContrast = useMemo(() => {
    if (!layout || sel?.kind !== "text") return null;
    const base = layout.elements.find((e) => e.kind === "rect" && !e.hidden && e.x <= 0 && e.y <= 0 && e.width >= size.width && e.height >= size.height);
    if (!base || base.kind !== "rect" || layout.elements.some((e) => e.kind === "shade" && !e.hidden)) return null;
    const r = contrastRatio(sel.fill, base.fill);
    return r < 3 ? r : null;
  }, [layout, sel, size.width, size.height]);

  if (!v) return <div className="card p-6 text-sm text-muted" role="status">{err ?? "Открываю редактор…"}</div>;
  if (!layout) return null;
  const locked = v.post.locked;
  const palette = v.brand.palette;
  const patch = (p: Record<string, unknown>) => sel && guard(() => setLayout(setElement(layout, sel.id, p)));
  const fonts = [{ label: "Как в шаблоне", value: "" }, ...v.fonts.bundled.map((f) => ({ label: f.family, value: `${f.family}, sans-serif` })), ...Array.from(new Map(v.fonts.brand.map((f) => [f.alias, f])).values()).map((f) => ({ label: `${f.family} (свой)`, value: `${f.alias}, sans-serif` }))];
  const curFont = sel?.kind === "text" ? (fonts.find((f) => f.value && sel.fontFamily?.startsWith(f.value.split(",")[0]!))?.value ?? "") : "";
  const box = sel && sel.kind !== "shade" ? elementBox(sel, size) : null;
  const visible = layout.elements.filter((e) => !e.hidden && e.kind !== "shade");
  const compareUrl = cmp ? v.versions.find((x) => x.version === cmp)?.outputUrls[si] ?? null : null;
  const Num = ({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void }) => (
    <label className="block text-xs font-semibold text-muted">{label}
      <div className="mt-1 flex items-center gap-2"><input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-11 flex-1" />
        <input type="number" aria-label={`${label}, число`} min={min} max={max} step={step} value={Math.round(value * 100) / 100} onChange={(e) => Number.isFinite(Number(e.target.value)) && onChange(Math.max(min, Math.min(max, Number(e.target.value))))} className="min-h-[44px] w-20 rounded-lg border border-line px-2 text-sm text-ink" /></div>
    </label>
  );
  const Color = ({ value, onChange, label }: { value: string; onChange: (c: string) => void; label: string }) => (
    <div className="text-xs font-semibold text-muted">{label}
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        {[...palette, "#FFFFFF", "#111111"].map((c) => <button key={c} type="button" aria-label={`Цвет ${c}`} onClick={() => onChange(c)} className={clsx("h-9 w-9 rounded-full border-2", value.toUpperCase() === c.toUpperCase() ? "border-ink" : "border-line")} style={{ background: c }} />)}
        <input aria-label={`${label}, HEX`} defaultValue={value} key={value} onBlur={(e) => /^#[\da-f]{6}$/iu.test(e.target.value) && onChange(e.target.value.toUpperCase())} className="min-h-[44px] w-24 rounded-lg border border-line px-2 font-mono text-sm text-ink" />
      </div>
    </div>
  );

  return (
    <div className="space-y-3" data-testid="layer-editor" onKeyDown={onKey}>
      {dialog}
      <style>{faces(v)}</style>
      <div className="flex flex-wrap items-center gap-2">
        <a href={`/content/posts/${postId}`} className={btn}>← К посту</a>
        <button className={btn} aria-label="Отменить" disabled={!canUndo(h) || locked} onClick={() => setH(undo(h))}>↶</button>
        <button className={btn} aria-label="Вернуть" disabled={!canRedo(h) || locked} onClick={() => setH(redo(h))}>↷</button>
        <button className="btn-primary min-h-[44px]" disabled={!anyDirty || busy || locked} onClick={save}>Сохранить версию{anyDirty ? ` (${dirty.filter(Boolean).length})` : ""}</button>
        <button className={btn} disabled={!anyDirty} onClick={() => { setH(historyOf(original.current)); setEid(null); }}>Сбросить правки</button>
        <span className="text-sm text-muted">Версия {v.version}{locked ? " · пост запланирован, править нельзя" : ""}</span>
      </div>
      {err && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm">{err}</p>}
      {msg && <p role="status" className="rounded-lg border border-ok/30 bg-ok/5 px-3 py-2 text-sm">{msg}</p>}

      <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Слайды">
        {v.slides.map((s, i) => (
          <button key={s.slide} onClick={() => { setSi(i); setEid(null); }} aria-label={`Слайд ${s.slide}`} aria-current={i === si} className={clsx("relative h-24 w-[77px] shrink-0 overflow-hidden rounded-lg border-2 bg-bg", i === si ? "border-primary" : "border-line")}>
            {s.outputUrl && <img src={s.outputUrl} alt="" className="h-full w-full object-cover" />}
            <span className="absolute bottom-0 left-0 bg-black/60 px-1.5 text-xs font-bold text-white">{s.slide}{dirty[i] ? " ●" : ""}</span>
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,540px)_minmax(0,1fr)]">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Инструменты">
            <button className={btn} disabled={locked} onClick={() => guard(() => { const r = addText(layout); setLayout(r.layout); setEid(r.id); setPanel("props"); })}>+ Текст</button>
            <button className={btn} disabled={locked} onClick={() => guard(() => { const r = addRect(layout, { fill: palette[1] ?? "#FFFFFF" }); setLayout(r.layout); setEid(r.id); setPanel("props"); })}>+ Плашка</button>
            <button className={btn} disabled={locked} onClick={() => guard(() => { const r = addCircle(layout, { fill: palette[1] ?? "#FFFFFF" }); setLayout(r.layout); setEid(r.id); setPanel("props"); })}>+ Круг</button>
            <button className={btn} disabled={locked} onClick={() => setPanel("photos")}>+ Фото</button>
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} className="h-5 w-5" />Привязка</label>
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} className="h-5 w-5" />Сетка</label>
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={safe} onChange={(e) => setSafe(e.target.checked)} className="h-5 w-5" />Безопасные зоны</label>
          </div>
          <div className="relative w-full overflow-hidden rounded-xl border border-line bg-[#1E2022]" style={{ aspectRatio: `${size.width} / ${size.height}`, touchAction: "none" }} tabIndex={0} aria-label={`Холст слайда ${si + 1}. Стрелки двигают выбранный слой, Delete удаляет`}>
            {exact ? <img src={exact} alt="Слайд как в экспорте" className="absolute inset-0 h-full w-full" data-testid="exact-preview" /> : (
              <svg ref={svgRef} viewBox={`0 0 ${size.width} ${size.height}`} className="absolute inset-0 h-full w-full select-none" onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerDown={() => setEid(null)} data-testid="canvas">
                <defs><clipPath id="slide-clip"><rect width={size.width} height={size.height} /></clipPath></defs>
                <g clipPath="url(#slide-clip)">
                  <rect width={size.width} height={size.height} fill="#1E2022" />
                  {bgBox && slide?.backgroundUrl && <image href={slide.backgroundUrl} x={bgBox.x} y={bgBox.y} width={bgBox.width} height={bgBox.height} preserveAspectRatio="none" />}
                  <g dangerouslySetInnerHTML={{ __html: svgInner }} data-testid="layers" />
                </g>
                {!locked && visible.map((e) => { const b = elementBox(e, size); return <rect key={e.id} x={b.x} y={b.y} width={Math.max(b.width, 24)} height={Math.max(b.height, 24)} fill="transparent" style={{ cursor: "move" }} onPointerDown={(ev) => down(ev, e.id, "move")} data-layer={e.id} />; })}
                {box && sel && !sel.hidden && (<g pointerEvents="none"><rect x={box.x} y={box.y} width={box.width} height={box.height} fill="none" stroke="#2F80ED" strokeWidth={3} strokeDasharray="10 6" /></g>)}
                {box && sel && !sel.hidden && !locked && sel.kind !== "logo" && <rect x={box.x + box.width - 22} y={box.y + box.height - 22} width={44} height={44} rx={10} fill="#2F80ED" stroke="#fff" strokeWidth={3} style={{ cursor: "nwse-resize" }} onPointerDown={(ev) => down(ev, sel.id, "resize")} data-testid="resize-handle" />}
                {guides.map((g, i) => g.axis === "x" ? <line key={i} x1={g.at} x2={g.at} y1={0} y2={size.height} stroke="#FF2D87" strokeWidth={2} pointerEvents="none" /> : <line key={i} x1={0} x2={size.width} y1={g.at} y2={g.at} stroke="#FF2D87" strokeWidth={2} pointerEvents="none" />)}
                {grid && <g pointerEvents="none" stroke="#fff" strokeOpacity={0.25} strokeWidth={1}>{Array.from({ length: 19 }, (_, i) => <line key={`v${i}`} x1={i * 54} x2={i * 54} y1={0} y2={size.height} />)}{Array.from({ length: 24 }, (_, i) => <line key={`h${i}`} x1={0} x2={size.width} y1={i * 54} y2={i * 54} />)}</g>}
                {safe && <g pointerEvents="none"><rect x={SAFE_MARGIN} y={SAFE_MARGIN} width={size.width - 2 * SAFE_MARGIN} height={size.height - 2 * SAFE_MARGIN} fill="none" stroke="#FFD400" strokeWidth={3} strokeDasharray="14 8" /><rect x={0} y={0} width={34} height={size.height} fill="#000" opacity={0.45} /><rect x={size.width - 34} y={0} width={34} height={size.height} fill="#000" opacity={0.45} /></g>}
              </svg>
            )}
            {compareUrl && <img src={compareUrl} alt={`Слайд в версии ${cmp}`} className="absolute inset-y-0 right-0 h-full w-1/2 border-l-2 border-white object-cover object-left" data-testid="compare-image" />}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className={btn} disabled={busy} onClick={() => (exact ? setExact(null) : showExact())}>{exact ? "Вернуться к редактированию" : "Показать как в экспорте"}</button>
            {safe && <span className="self-center text-xs text-muted">Жёлтая рамка — поля 48 px; затемнены края, которые обрежет сетка профиля Instagram.</span>}
          </div>
          {lowContrast !== null && <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">Низкий контраст текста с фоном ({lowContrast.toFixed(1)}:1). Выберите более светлый или тёмный цвет.</p>}
          {lint.length > 0 && <ul className="space-y-1 text-sm" aria-label="Замечания к слайду">{lint.slice(0, 5).map((i, k) => <li key={k} className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-1.5">{issueText({ code: i.rule, label: LINT_TEXT[i.rule] ?? i.rule, detail: i.element, slide: null })}</li>)}</ul>}
          {slide?.note && <p className="rounded-lg border border-line bg-bg px-3 py-2 text-sm">{slide.note}</p>}
        </div>

        <div className="space-y-3">
          <nav className="flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label="Панели редактора">
            {([["props", "Свойства"], ["layers", "Слои"], ["photos", "Фото"], ["versions", "Версии"], ["learn", "Оценка"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={panel === k} onClick={() => setPanel(k)} className={clsx("-mb-px min-h-[44px] whitespace-nowrap border-b-2 px-3 text-sm font-semibold", panel === k ? "border-primary text-ink" : "border-transparent text-muted")}>{l}</button>)}
          </nav>

          {panel === "props" && (
            <div className="space-y-3">
              {!sel && <div className="space-y-3"><p className="text-sm text-muted">Нажмите на слой на слайде или выберите его во вкладке «Слои».</p>
                {slide?.backgroundUrl && <fieldset className="space-y-2 rounded-lg border border-line p-3"><legend className="px-1 text-sm font-bold">Фон слайда</legend>
                  <Num label="Масштаб фона" value={layout.background.zoom} min={1} max={4} step={0.05} onChange={(n) => guard(() => setLayout(setBackground(layout, { zoom: n })))} />
                  <Num label="Фон: по горизонтали" value={layout.background.focusX} min={0} max={1} step={0.01} onChange={(n) => guard(() => setLayout(setBackground(layout, { focusX: n })))} />
                  <Num label="Фон: по вертикали" value={layout.background.focusY} min={0} max={1} step={0.01} onChange={(n) => guard(() => setLayout(setBackground(layout, { focusY: n })))} /></fieldset>}</div>}
              {sel && (
                <div className="space-y-3 rounded-lg border border-line p-3" data-testid="props">
                  <div className="flex flex-wrap items-center justify-between gap-2"><b>{layerName(sel)}</b><span className="text-xs text-muted">{KIND_LABEL[sel.kind]}</span></div>
                  {sel.kind === "text" && <>
                    <label className="block text-xs font-semibold text-muted">Текст<textarea aria-label="Текст слоя" rows={3} value={sel.text} onChange={(e) => patch({ text: e.target.value })} className={clsx(field, "mt-1 py-2")} /></label>
                    <label className="block text-xs font-semibold text-muted">Шрифт<select aria-label="Шрифт" value={curFont} onChange={(e) => patch({ fontFamily: e.target.value || undefined })} className={clsx(field, "mt-1")}>{fonts.map((f) => <option key={f.label} value={f.value}>{f.label}</option>)}</select></label>
                    <Num label="Размер текста" value={sel.fontSize} min={12} max={300} onChange={(n) => patch({ fontSize: n, ...(sel.lineHeight ? { lineHeight: Math.round(n * (sel.lineHeight / sel.fontSize)) } : {}) })} />
                    <label className="block text-xs font-semibold text-muted">Насыщенность<select aria-label="Насыщенность" value={sel.weight} onChange={(e) => patch({ weight: Number(e.target.value) })} className={clsx(field, "mt-1")}>{[400, 500, 600, 700, 800].map((w) => <option key={w} value={w}>{w === 400 ? "Обычный" : w === 700 ? "Жирный" : w}</option>)}</select></label>
                    <Color label="Цвет текста" value={sel.fill} onChange={(c) => patch({ fill: c })} />
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Выравнивание текста">{(["start", "middle", "end"] as const).map((a) => <button key={a} className={clsx(btn, (sel.anchor ?? "start") === a && "border-primary")} onClick={() => patch({ anchor: a })}>{a === "start" ? "Слева" : a === "middle" ? "По центру" : "Справа"}</button>)}</div>
                    <Num label="Межстрочный интервал" value={sel.lineHeight ?? Math.round(sel.fontSize * 1.2)} min={8} max={400} onChange={(n) => patch({ lineHeight: n })} />
                    <Num label="Расстояние между буквами" value={sel.letterSpacing ?? 0} min={-10} max={40} step={0.5} onChange={(n) => patch({ letterSpacing: n })} />
                    <Num label="Ширина блока" value={sel.wrapWidth ?? 800} min={40} max={1080} onChange={(n) => patch({ wrapWidth: n })} />
                  </>}
                  {(sel.kind === "rect" || sel.kind === "circle" || sel.kind === "product") && <Color label="Цвет" value={sel.fill} onChange={(c) => patch({ fill: c })} />}
                  {sel.kind === "rect" && <>
                    <Num label="Ширина" value={sel.width} min={0} max={1080} onChange={(n) => patch({ width: n })} /><Num label="Высота" value={sel.height} min={0} max={size.height} onChange={(n) => patch({ height: n })} />
                    <Num label="Скругление" value={sel.rx ?? 0} min={0} max={400} onChange={(n) => patch({ rx: n })} />
                  </>}
                  {sel.kind === "circle" && <Num label="Радиус" value={sel.r} min={4} max={1000} onChange={(n) => patch({ r: n })} />}
                  {sel.kind === "image" && <>
                    <Num label="Ширина" value={sel.width} min={8} max={1080} onChange={(n) => patch({ width: n })} /><Num label="Высота" value={sel.height} min={8} max={size.height} onChange={(n) => patch({ height: n })} />
                    <label className="block text-xs font-semibold text-muted">Вписывание<select aria-label="Вписывание" value={sel.fit} onChange={(e) => patch({ fit: e.target.value })} className={clsx(field, "mt-1")}><option value="cover">Заполнить</option><option value="contain">Вписать целиком</option></select></label>
                    <Num label="Масштаб кадра" value={sel.zoom} min={1} max={4} step={0.05} onChange={(n) => patch({ zoom: n })} /><Num label="Кадр: по горизонтали" value={sel.focusX} min={0} max={1} step={0.01} onChange={(n) => patch({ focusX: n })} /><Num label="Кадр: по вертикали" value={sel.focusY} min={0} max={1} step={0.01} onChange={(n) => patch({ focusY: n })} />
                    <Num label="Скругление" value={sel.rx ?? 0} min={0} max={400} onChange={(n) => patch({ rx: n })} />
                  </>}
                  {sel.kind !== "shade" && <Num label="Прозрачность (1 = непрозрачно)" value={"opacity" in sel && sel.opacity !== undefined ? sel.opacity : 1} min={0} max={1} step={0.05} onChange={(n) => patch({ opacity: n })} />}
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Выровнять по полям">
                    {([["left", "⇤"], ["center", "↔"], ["right", "⇥"], ["top", "⤒"], ["middle", "↕"], ["bottom", "⤓"]] as [Align, string][]).map(([a, g]) => <button key={a} className={btn} aria-label={`Выровнять: ${a}`} disabled={locked} onClick={() => guard(() => setLayout(alignElement(layout, sel.id, a)))}>{g}</button>)}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button className={btn} disabled={locked} onClick={() => guard(() => { const r = duplicateElement(layout, sel.id); setLayout(r.layout); setEid(r.id); })}>Дублировать</button>
                    <button className={btn} disabled={locked} onClick={() => guard(() => { setLayout(removeElement(layout, sel.id)); setEid(null); })}>Удалить</button>
                    <button className={btn} disabled={locked || v.slides.length < 2} onClick={() => { const nd = applyStyleToAllSlides(deck, layout, sel.id); setH(edit(h, nd)); setMsg("Оформление слоя применено ко всем слайдам (текст и позиции не менялись)."); }}>Применить ко всем слайдам</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {panel === "layers" && (
            <ul className="space-y-1" aria-label="Слои сверху вниз" data-testid="layer-list">
              {[...layout.elements].reverse().map((e) => (
                <li key={e.id} className={clsx("flex items-center gap-1 rounded-lg border px-2", e.id === eid ? "border-primary bg-primary/5" : "border-line")}>
                  <button className="min-h-[44px] flex-1 truncate text-left text-sm" onClick={() => { setEid(e.id); setPanel("props"); }}>{e.hidden ? "◌ " : ""}{layerName(e)}</button>
                  <button className={btn} aria-label={e.hidden ? "Показать слой" : "Скрыть слой"} disabled={locked} onClick={() => guard(() => setLayout(setElement(layout, e.id, { hidden: !e.hidden })))}>{e.hidden ? "👁" : "—"}</button>
                  <button className={btn} aria-label="Выше" disabled={locked} onClick={() => guard(() => setLayout(reorder(layout, e.id, "forward" as Stack)))}>↑</button>
                  <button className={btn} aria-label="Ниже" disabled={locked} onClick={() => guard(() => setLayout(reorder(layout, e.id, "backward" as Stack)))}>↓</button>
                </li>
              ))}
            </ul>
          )}

          {panel === "photos" && (
            <div className="space-y-3">
              <label className={clsx(btn, "cursor-pointer")}>Загрузить фото<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ""; }} /></label>
              <p className="text-xs text-muted">Место съёмки и камера удаляются при загрузке.</p>
              <p className="text-xs text-muted">ИИ видит фото, только если это включено в «Знания бренда → Фото».</p>
              <div className="grid grid-cols-3 gap-2">
                {v.photos.map((p) => (
                  <div key={p.id} className="space-y-1">
                    <img src={p.url} alt={p.title} className="aspect-square w-full rounded-lg border border-line object-cover" />
                    <button className={clsx(btn, "w-full text-xs")} disabled={locked || !p.width} onClick={() => guard(() => { const r = addImage(layout, { assetId: p.id, naturalWidth: p.width ?? 1000, naturalHeight: p.height ?? 1000 }); setLayout(r.layout); setEid(r.id); setPanel("props"); })}>Слоем</button>
                    <button className={clsx(btn, "w-full text-xs")} disabled={locked || anyDirty || busy} title={anyDirty ? "Сначала сохраните правки" : ""} onClick={() => api(`/api/content/carousel/${postId}`, { method: "POST", body: { action: "background", slide: si + 1, assetId: p.id } }).then(() => { setMsg("Фото стало фоном слайда."); load(); }).catch((e) => setErr(errorMessage(e)))}>Фоном</button>
                  </div>
                ))}
                {!v.photos.length && <p className="col-span-3 text-sm text-muted">В библиотеке бренда пока нет фото.</p>}
              </div>
              {slide?.backgroundAssetId && <button className={btn} disabled={locked || anyDirty || busy} onClick={() => api(`/api/content/carousel/${postId}`, { method: "POST", body: { action: "background", slide: si + 1, assetId: null } }).then(() => { setMsg("Фон слайда убран."); load(); }).catch((e) => setErr(errorMessage(e)))}>Убрать фон слайда</button>}
              <div className="rounded-lg border border-line p-3 text-sm" data-testid="regen">
                <b>Новая картинка этого слайда</b>
                <p className="mt-1 text-muted">{v.regen?.can ? `Текст и макет не изменятся. Одна картинка от ИИ: осталось на пост ${v.regen.perPostLeft ?? "без лимита"}, на сегодня ${v.regen.todayLeft}.` : v.regen?.reason ?? "Проверяю…"}</p>
                <button className={clsx(btn, "mt-2")} disabled={!v.regen?.can || busy || locked || anyDirty} onClick={async () => (await ask({ title: t("common.confirm.newPicture.title"), text: t("common.confirm.newPicture.text"), ok: t("common.confirm.newPicture.ok"), no: t("common.confirm.newPicture.no") })) && act({ action: "regenerate", slide: si + 1 }, "Новая картинка готова, текст не менялся.")}>Создать новую картинку</button>
                {anyDirty && <p className="mt-1 text-xs text-muted">Сначала сохраните правки.</p>}
              </div>
            </div>
          )}

          {panel === "versions" && (
            <ul className="space-y-2" aria-label="Версии">
              {v.versions.map((x) => (
                <li key={x.version} className="flex items-center gap-2 rounded-lg border border-line p-2">
                  {x.outputUrls[si] && <img src={x.outputUrls[si]!} alt="" className="h-16 w-[51px] rounded border border-line object-cover" />}
                  <div className="min-w-0 flex-1 text-sm"><b>Версия {x.version}</b> · {SRC[x.source] ?? x.source}<div className="truncate text-xs text-muted">{x.instruction ?? ""}</div></div>
                  {x.version !== v.version && <>
                    <button className={clsx(btn, cmp === x.version && "border-primary")} onClick={() => setCmp(cmp === x.version ? null : x.version)}>Сравнить</button>
                    <button className={btn} disabled={busy || locked || anyDirty} onClick={async () => (await ask({ title: t("common.confirm.restore.title", { n: x.version }), text: t("common.confirm.restore.text"), ok: t("common.confirm.restore.ok"), no: t("common.confirm.restore.no") })) && act({ action: "restore", version: x.version }, `Возврат к версии ${x.version}: создана новая версия.`)}>Вернуть</button>
                  </>}
                </li>
              ))}
              {cmp && <li className="text-xs text-muted">Справа на холсте показана версия {cmp} этого слайда.</li>}
            </ul>
          )}

          {panel === "learn" && (
            <div className="space-y-3">
              <fieldset className="space-y-2 rounded-lg border border-line p-3"><legend className="px-1 text-sm font-bold">Оценка слайда {si + 1}</legend>
                <div className="flex gap-2"><button className={clsx(btn, rate.sentiment === "good" && "border-ok")} aria-pressed={rate.sentiment === "good"} onClick={() => setRate({ ...rate, sentiment: "good", reasons: [] })}>👍 Хороший</button><button className={clsx(btn, rate.sentiment === "bad" && "border-bad")} aria-pressed={rate.sentiment === "bad"} onClick={() => setRate({ ...rate, sentiment: "bad" })}>👎 Не нравится</button></div>
                {rate.sentiment === "bad" && <div className="flex flex-wrap gap-1.5" role="group" aria-label="Что не так">{REASONS.map(([k, l]) => <button key={k} aria-pressed={rate.reasons.includes(k)} onClick={() => setRate({ ...rate, reasons: rate.reasons.includes(k) ? rate.reasons.filter((x) => x !== k) : [...rate.reasons, k] })} className={clsx("min-h-[44px] rounded-full border px-3 text-sm", rate.reasons.includes(k) ? "border-primary bg-primary/10" : "border-line")}>{l}</button>)}</div>}
                <textarea aria-label="Комментарий к оценке" rows={2} maxLength={500} placeholder="Комментарий (по желанию)" value={rate.comment} onChange={(e) => setRate({ ...rate, comment: e.target.value })} className={clsx(field, "py-2")} />
                <button className={btn} disabled={!rate.sentiment || busy} onClick={() => act({ action: "rate", slide: si + 1, sentiment: rate.sentiment, reasons: rate.reasons, ...(rate.comment ? { comment: rate.comment } : {}) }, "Оценка сохранена. После трёх похожих оценок появится предложение урока в «Решениях».", false).then(() => setRate({ sentiment: null, reasons: [], comment: "" }))}>Сохранить оценку</button>
              </fieldset>
              <div className="rounded-lg border border-line p-3 text-sm"><b>Применённые уроки</b>
                {v.appliedLessons.length ? <ul className="mt-1 list-disc pl-5">{v.appliedLessons.map((l) => <li key={l.id}>{l.rule}</li>)}</ul> : <p className="mt-1 text-muted">В этой версии уроки не применялись. Урок появляется после одобрения в «Решениях».</p>}
              </div>
              {v.activeLessons.length > 0 && <div className="rounded-lg border border-line p-3 text-sm"><b>Уроки бренда</b><ul className="mt-1 space-y-1">{v.activeLessons.map((l) => <li key={l.id} className="flex items-start justify-between gap-2"><span>{l.rule} <i className="text-xs text-muted">({l.status === "active" ? "включён" : "ждёт решения"})</i></span>{v.perms.lessons && <button className="min-h-[44px] shrink-0 text-xs font-semibold text-bad-text" onClick={() => api("/api/content/editor/lessons", { method: "POST", body: { business: v.post.business, id: l.id, action: "archive" } }).then(() => load()).catch((e) => setErr(errorMessage(e)))}>Выключить</button>}</li>)}</ul></div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
