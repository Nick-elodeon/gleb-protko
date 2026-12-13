"use client";
/**
 * The montage timeline — port of Social Assist `montage-timeline.tsx` (07.12, screen parity): a header with the title, the add
 * tools, the zoom slider (8–240 px/s) and «Весь ролик»; lane names; a sticky ruler that scrubs; lanes for plaques, own material
 * (b-roll), captions, zooms / caption pauses and hand-lowered music, in OUTPUT seconds (after the cuts). Drag an item to move it,
 * its edge (8 px handle) to trim (min 0.3 s); edges snap to other items, the playhead and the clip ends (7 px); cut joins; the
 * view follows the playhead; it fits the clip until the person zooms by hand. Keyboard on a focused item: ←/→ move 0.1 s (Shift
 * 1 s), Alt+←/→ right edge, Alt+Shift+←/→ left edge, Enter selects. A drag is one history step (`onLive` while dragging, `onCommit`).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import type { MontageProject } from "@/lib/montage/types";
import type { TimeMap } from "@/lib/montage/time-map";
import { buildTimeMap } from "@/lib/montage/time-map";
import type { MontageDoc } from "@/lib/video-editor/doc";
import { dragRange, itemsOf, setRange, sourceRangeForOutput, type TlItem, type TlLane, type TlRef } from "@/lib/video-editor/timeline";
import { fitPps, itemKeyMove, nudgeItem, tickStep, TL_ZOOM_MAX, TL_ZOOM_MIN } from "@/lib/video-editor/editor-ui";
import { t as tl } from "@/i18n";
import type { DecodedAudio } from "@/lib/video-editor/client/media";
import { VideoRow } from "./timeline-video";

const SNAP_PX = 7;
const LANES: Array<{ id: TlLane; name: () => string; empty: () => string }> = [
  { id: 0, name: () => tl("montage.tl.lanePlaques"), empty: () => tl("montage.tl.emptyPlaques") },
  { id: 1, name: () => tl("montage.tl.laneInserts"), empty: () => tl("montage.tl.emptyInserts") },
  { id: 2, name: () => tl("montage.tl.laneCaptions"), empty: () => tl("montage.tl.emptyCaptions") },
  { id: 3, name: () => tl("montage.tl.laneZoom"), empty: () => tl("montage.tl.emptyZoom") },
  { id: 4, name: () => tl("montage.tl.laneMusic"), empty: () => tl("montage.tl.emptyMusic") },
];

type Props = {
  doc: MontageDoc; mp: MontageProject; map: TimeMap | null;
  /** playhead, source seconds */
  t: number;
  selected: TlRef | null; onSelect: (r: TlRef | null) => void;
  /** seek in OUTPUT seconds */
  onSeekOutput: (o: number) => void;
  /** live change while dragging (no history) */
  onLive: (d: MontageDoc) => void;
  /** one history step when a drag ends */
  onCommit: (before: MontageDoc) => void;
  /** one history step from the keyboard (move / trim of the focused item) */
  onChange?: (d: MontageDoc) => void;
  canWrite: boolean;
  /** add buttons in the header (SA: graphics, zoom, no captions) */
  tools?: ReactNode;
  /** the empty plaques lane opens the graphics picker (SA `onAddGraphic`) */
  onAddGraphic?: () => void;
  /** the empty own-material lane opens the material picker */
  onAddInsert?: () => void;
  /** SA MG8: removes a punch zoom with one tap (the × on its block) */
  onRemovePunch?: (r: TlRef) => void;
  /** a double click on a caption block: its text opens for editing in the side pane */
  onEditCard?: (r: TlRef) => void;
  /** the source for the thumbnails of the «Видео» row (the player's own URL) and the decoded sound for its wave */
  videoUrl?: string | null;
  audio?: DecodedAudio | null;
};
type Drag = { item: TlItem; mode: "move" | "l" | "r"; x0: number; before: MontageDoc };

export function Timeline({ doc, mp, map, t, selected, onSelect, onSeekOutput, onLive, onCommit, onChange, canWrite, tools, onAddGraphic, onAddInsert, onRemovePunch, onEditCard, videoUrl, audio }: Props) {
  const [pps, setPps] = useState(60);
  const [snapAt, setSnapAt] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const timeMap = useMemo(() => map ?? buildTimeMap(mp.duration, mp.cuts ?? []), [map, mp.duration, mp.cuts]);
  const outDur = timeMap.outputDuration;
  const items = useMemo(() => itemsOf({ ...mp, inserts: doc.inserts, musicDips: doc.musicDips }), [mp, doc.inserts, doc.musicDips]);
  const outT = useMemo(() => {
    const seg = timeMap.kept.find((s) => t >= s.sourceStart && t <= s.sourceEnd);
    return seg ? seg.outputStart + t - seg.sourceStart : Math.min(outDur, t);
  }, [t, timeMap, outDur]);
  const width = Math.max(1, outDur) * pps;

  // SA: fit the whole clip when the clip or the panel width changes, until the person picks a scale by hand (then keep theirs)
  const userZoom = useRef(false);
  // the lane names are inside the scroller (sticky on the left, so they stay level with the lanes when it scrolls): the clip gets the rest
  const names = useRef<HTMLDivElement>(null);
  const visibleW = useCallback(() => { const el = scroller.current; return el ? el.clientWidth - (names.current?.offsetWidth ?? 0) : 0; }, []);
  const fit = (floor?: number) => { const w = visibleW(); if (!w || !outDur) return; setPps(fitPps(w, outDur, floor)); };
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => { if (!userZoom.current) fitRef.current(); }, [outDur]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; if (!userZoom.current) fitRef.current(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // follow the playhead
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const x = outT * pps, w = visibleW();
    if (x < el.scrollLeft || x > el.scrollLeft + w - 40) el.scrollLeft = Math.max(0, x - w * 0.3);
  }, [outT, pps]);

  const begin = (e: React.PointerEvent, it: TlItem, mode: Drag["mode"]) => {
    e.stopPropagation();
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* pointer gone */ }
    onSelect(it.ref);
    if (it.locked || !canWrite) return;
    drag.current = { item: it, mode, x0: e.clientX, before: docRef.current };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const points = [0, outDur, outT, ...items.filter((i) => !(i.ref.kind === d.item.ref.kind && i.ref.key === d.item.ref.key)).flatMap((i) => [i.start, i.end])];
    const r = dragRange({ mode: d.mode, start: d.item.start, end: d.item.end, min: d.item.segment.outputStart, max: d.item.segment.outputEnd }, (e.clientX - d.x0) / pps, points, SNAP_PX / pps);
    setSnapAt(r.hit);
    try {
      const src = sourceRangeForOutput(d.item, r.start, r.end);
      onLive(setRange(d.before as never, d.item.ref, src.start, src.end) as MontageDoc);
    } catch { /* outside its piece: ignored */ }
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    setSnapAt(null);
    if (d && docRef.current !== d.before) onCommit(d.before);
  };
  const scrub = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    onSeekOutput(Math.max(0, Math.min(outDur, (e.clientX - r.left) / pps)));
  };
  const onItemKey = (e: React.KeyboardEvent, i: TlItem) => {
    if (e.key === "Enter") { onSelect(i.ref); onSeekOutput(i.start + 0.05); return; }
    const k = itemKeyMove(e);
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(i.ref);
    if (!canWrite || !onChange) return;
    const next = nudgeItem(docRef.current, i, k.mode, k.dt);
    if (next) onChange(next);
  };
  const ticks = useMemo(() => {
    const step = tickStep(pps);
    return Array.from({ length: Math.floor(outDur / step) + 1 }, (_, i) => i * step);
  }, [outDur, pps]);
  const lanes = LANES.filter((l) => l.id !== 4 || doc.music || doc.musicDips?.length);
  // after a keyboard move the item re-renders under a new key: keep the focus on it
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    if (!focusKey.current) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-tl-key="${CSS.escape(focusKey.current)}"]`);
    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  });

  return (
    <div className="tl" data-testid="timeline" aria-label={tl("montage.tl.title")}>
      <div className="tl-head">
        <span className="tl-title" title={tl("montage.tl.hint")}>{tl("montage.tl.title")}</span>
        {tools && <div className="tl-tools">{tools}</div>}
        <span className="flex-1" />
        <div className="tl-zoom">
          <span aria-hidden="true">−</span>
          <input type="range" min={TL_ZOOM_MIN} max={TL_ZOOM_MAX} value={Math.round(pps)} onChange={(e) => { userZoom.current = true; setPps(Number(e.target.value)); }} aria-label={tl("montage.tl.zoom")} title={tl("montage.tl.hint")} data-testid="tl-zoom-range" />
          <span aria-hidden="true">+</span>
          <button type="button" className="btn-quiet" onClick={() => { userZoom.current = false; fit(TL_ZOOM_MIN); }} data-testid="tl-fit">{tl("montage.tl.fit")}</button>
        </div>
      </div>
      <div className="tl-body">
        <div className="tl-scroll" ref={scroller} data-testid="timeline-scroll">
          <div className="tl-rows">
          <div className="tl-names" ref={names}><div className="tl-corner" aria-hidden="true" /><div className="tl-name tl-name-video"><span>{tl("montage.vrow.lane")}</span></div>{lanes.map((l) => <div key={l.id} className="tl-name"><span>{l.name()}</span></div>)}</div>
          <div className="tl-canvas" style={{ width }} data-pps={Math.round(pps)} onPointerDown={(e) => { if (e.target === e.currentTarget) onSelect(null); }}>
            <div className="tl-ruler" data-testid="timeline-ruler"
              onPointerDown={(e) => { scrub(e); try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* gone */ } }}
              onPointerMove={(e) => { if (e.buttons === 1) scrub(e); }}>
              {ticks.map((x) => <span key={x} style={{ left: x * pps }}>{x}{tl("montage.tl.sec")}</span>)}
            </div>
            <VideoRow doc={doc} timeMap={timeMap} pps={pps} scroller={scroller} visibleW={visibleW} selected={selected} onSelect={onSelect} onSeekOutput={onSeekOutput}
              onLive={onLive} onCommit={onCommit} canWrite={canWrite} videoUrl={videoUrl} audio={audio} />
            {lanes.map((l) => {
              const mine = items.filter((i) => i.lane === l.id);
              const add = canWrite ? (l.id === 0 ? onAddGraphic : l.id === 1 ? onAddInsert : undefined) : undefined;
              return (
                <div key={l.id} className="tl-lane" data-lane={l.id} onPointerDown={(e) => { if (e.target === e.currentTarget) { onSelect(null); scrub(e); } }}>
                  {!mine.length && (add
                    ? <button type="button" className="tl-empty" onClick={add} data-testid={l.id === 0 ? "tl-add-graphic" : "tl-add-insert"}>{l.id === 0 ? tl("montage.tl.addGraphicLane") : tl("montage.tl.addInsertLane")}</button>
                    : <span className="tl-empty">{l.empty()}</span>)}
                  {mine.map((i) => {
                    const sel = selected?.kind === i.ref.kind && selected.key === i.ref.key;
                    const key = `${i.ref.kind}${i.ref.key}:${i.fragment}`;
                    return (
                      <div key={key} data-tl-key={`${i.ref.kind}:${i.ref.key}`} role="button" tabIndex={0} aria-pressed={sel} aria-disabled={i.locked}
                        aria-label={`${tl("montage.tl.item", { label: i.label, start: i.start.toFixed(1), end: i.end.toFixed(1) })}${i.locked ? tl("montage.tl.locked") : ""}`}
                        aria-keyshortcuts="ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Enter"
                        data-testid={`tl-${i.ref.kind}`}
                        className={clsx("tl-item", `k-${i.ref.kind}`, i.punch && "punch", sel && "sel", i.locked && "locked", !canWrite && "ro")}
                        style={{ left: i.start * pps, width: Math.max(8, (i.end - i.start) * pps) }}
                        title={i.locked ? tl("montage.tl.locked") : i.label}
                        // a block reached with Tab is the selected one: Delete then acts on what has the focus
                        onFocus={() => { focusKey.current = `${i.ref.kind}:${i.ref.key}`; if (!sel) onSelect(i.ref); }}
                        onBlur={() => { focusKey.current = null; }}
                        onPointerDown={(e) => { if (i.locked || !canWrite) { e.stopPropagation(); onSelect(i.ref); onSeekOutput(i.start + 0.05); return; } begin(e, i, "move"); }}
                        onPointerMove={move} onPointerUp={end} onPointerCancel={end}
                        onDoubleClick={() => { onSeekOutput(i.start + 0.05); if (i.ref.kind === "card" && canWrite) onEditCard?.(i.ref); }}
                        onKeyDown={(e) => onItemKey(e, i)}>
                        {!i.locked && canWrite && <i className="h l" onPointerDown={(e) => begin(e, i, "l")} onPointerMove={move} onPointerUp={end} />}
                        {i.punch && onRemovePunch && canWrite && <button type="button" className="tl-x" data-testid="tl-punch-remove" aria-label={tl("montage.tl.punchRemove")} title={tl("montage.tl.punchRemove")}
                          onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onRemovePunch(i.ref); }}>×</button>}
                        <b>{i.punch ? tl("montage.tl.punchLabel", { scale: i.label }) : i.label}</b>
                        {!i.locked && canWrite && <i className="h r" onPointerDown={(e) => begin(e, i, "r")} onPointerMove={move} onPointerUp={end} />}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {timeMap.kept.slice(1).map((s) => <div key={s.outputStart} className="tl-join" style={{ left: s.outputStart * pps }} title={tl("montage.tl.join")} />)}
            {snapAt !== null && <div className="tl-snap" style={{ left: snapAt * pps }} />}
            <div className="tl-head-line" style={{ left: outT * pps }} data-testid="timeline-head"><i /></div>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}
