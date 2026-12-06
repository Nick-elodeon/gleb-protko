"use client";
/**
 * The montage timeline (ported from Social Assist `montage-timeline.tsx`): lanes for plaques, own material, captions, zooms /
 * caption pauses and hand-lowered music, in OUTPUT seconds (after the cuts). Drag an item to move it, its edge to change its
 * length (min 0.3 s); edges snap to other items and to the playhead; zoom slider, ruler, cut joins, follow the playhead.
 * A drag is one history step (`setLive` while dragging, `commitSince` at the end).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import type { MontageProject } from "@/lib/montage/types";
import type { TimeMap } from "@/lib/montage/time-map";
import { buildTimeMap } from "@/lib/montage/time-map";
import type { MontageDoc } from "@/lib/video-editor/doc";
import { dragRange, itemsOf, setRange, sourceRangeForOutput, type TlItem, type TlLane, type TlRef } from "@/lib/video-editor/timeline";
import { t as tl } from "@/i18n";

const SNAP_PX = 7;
const LANES: Array<{ id: TlLane; name: () => string; empty: () => string; tone: string }> = [
  { id: 0, name: () => tl("montage.tl.lanePlaques"), empty: () => tl("montage.tl.emptyPlaques"), tone: "bg-primary/85 text-white" },
  { id: 1, name: () => tl("montage.tl.laneInserts"), empty: () => tl("montage.tl.emptyInserts"), tone: "bg-[#2E9E6B] text-white" },
  { id: 2, name: () => tl("montage.tl.laneCaptions"), empty: () => tl("montage.tl.emptyCaptions"), tone: "bg-ink/70 text-white" },
  { id: 3, name: () => tl("montage.tl.laneZoom"), empty: () => tl("montage.tl.emptyZoom"), tone: "bg-warn/80 text-ink" },
  { id: 4, name: () => tl("montage.tl.laneMusic"), empty: () => tl("montage.tl.emptyMusic"), tone: "bg-[#4F7BFF] text-white" },
];
const KIND_TONE: Partial<Record<TlRef["kind"], string>> = { anim: "bg-[#4F7BFF] text-white", quiet: "bg-stone-2 text-ink border border-dashed border-ink/40" };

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
  canWrite: boolean;
};
type Drag = { item: TlItem; mode: "move" | "l" | "r"; x0: number; before: MontageDoc };

export function Timeline({ doc, mp, map, t, selected, onSelect, onSeekOutput, onLive, onCommit, canWrite }: Props) {
  const [pps, setPps] = useState(40);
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

  // fit the whole clip when its length changes; keep the zoom afterwards
  useEffect(() => {
    const el = scroller.current;
    if (!el || !outDur) return;
    setPps(Math.max(16, Math.min(160, (el.clientWidth - 16) / outDur)));
  }, [outDur]);
  // follow the playhead
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const x = outT * pps;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 30) el.scrollLeft = Math.max(0, x - el.clientWidth * 0.3);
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
  const ticks = useMemo(() => {
    const step = pps > 90 ? 1 : pps > 45 ? 2 : pps > 20 ? 5 : 10;
    return Array.from({ length: Math.floor(outDur / step) + 1 }, (_, i) => i * step);
  }, [outDur, pps]);
  const lanes = LANES.filter((l) => l.id !== 4 || doc.music || doc.musicDips?.length);

  return (
    <div className="rounded-lg border border-line bg-white" data-testid="timeline" aria-label={tl("montage.tl.title")}>
      <div className="flex items-center gap-2 border-b border-line px-2 py-1">
        <span className="text-xs font-semibold" title={tl("montage.tl.hint")}>{tl("montage.tl.title")}</span>
        <span className="flex-1" />
        <input type="range" min={10} max={240} value={pps} onChange={(e) => setPps(Number(e.target.value))} aria-label={tl("montage.tl.zoom")} className="h-6 w-24 accent-primary" />
      </div>
      <div className="flex">
        <div className="w-[76px] shrink-0 border-r border-line pt-5 text-micro leading-tight text-muted">
          {lanes.map((l) => <div key={l.id} className="flex h-8 items-center px-1.5">{l.name()}</div>)}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto" ref={scroller}>
          <div className="relative select-none" style={{ width }} onPointerDown={(e) => { if (e.target === e.currentTarget) onSelect(null); }}>
            <div className="relative h-5 cursor-pointer border-b border-line bg-stone-2/60 text-micro text-muted" data-testid="timeline-ruler"
              onPointerDown={(e) => { scrub(e); try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* gone */ } }}
              onPointerMove={(e) => { if (e.buttons === 1) scrub(e); }}>
              {ticks.map((x) => <span key={x} className="absolute top-0.5 -translate-x-1/2 tabular-nums" style={{ left: x * pps }}>{x}{tl("montage.tl.sec")}</span>)}
            </div>
            {lanes.map((l) => {
              const mine = items.filter((i) => i.lane === l.id);
              return (
                <div key={l.id} className="relative h-8 border-b border-line/60 last:border-b-0" onPointerDown={(e) => { if (e.target === e.currentTarget) { onSelect(null); scrub(e); } }}>
                  {!mine.length && <span className="pointer-events-none absolute left-2 top-2 text-micro text-muted">{l.empty()}</span>}
                  {mine.map((i) => {
                    const sel = selected?.kind === i.ref.kind && selected.key === i.ref.key;
                    return (
                      <div key={`${i.ref.kind}${i.ref.key}:${i.fragment}`} role="button" tabIndex={0} aria-pressed={sel} aria-disabled={i.locked}
                        aria-label={`${tl("montage.tl.item", { label: i.label, start: i.start.toFixed(1), end: i.end.toFixed(1) })}${i.locked ? tl("montage.tl.locked") : ""}`}
                        data-testid={`tl-${i.ref.kind}`}
                        className={clsx("absolute top-1 flex h-6 items-center overflow-hidden rounded text-micro font-semibold", KIND_TONE[i.ref.kind] ?? l.tone,
                          sel && "ring-2 ring-ink ring-offset-1", i.locked ? "cursor-pointer opacity-60" : canWrite ? "cursor-grab active:cursor-grabbing" : "cursor-pointer")}
                        style={{ left: i.start * pps, width: Math.max(8, (i.end - i.start) * pps) }}
                        title={i.locked ? tl("montage.tl.locked") : i.label}
                        onPointerDown={(e) => { if (i.locked || !canWrite) { e.stopPropagation(); onSelect(i.ref); onSeekOutput(i.start + 0.05); return; } begin(e, i, "move"); }}
                        onPointerMove={move} onPointerUp={end} onPointerCancel={end}
                        onDoubleClick={() => onSeekOutput(i.start + 0.05)}
                        onKeyDown={(e) => { if (e.key === "Enter") { onSelect(i.ref); onSeekOutput(i.start + 0.05); } }}>
                        {!i.locked && canWrite && <i className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-black/20" onPointerDown={(e) => begin(e, i, "l")} onPointerMove={move} onPointerUp={end} />}
                        <b className="truncate px-2.5 font-semibold">{i.label}</b>
                        {!i.locked && canWrite && <i className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-black/20" onPointerDown={(e) => begin(e, i, "r")} onPointerMove={move} onPointerUp={end} />}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {timeMap.kept.slice(1).map((s) => <div key={s.outputStart} className="pointer-events-none absolute bottom-0 top-5 w-px bg-bad/60" style={{ left: s.outputStart * pps }} title={tl("montage.tl.join")} />)}
            {snapAt !== null && <div className="pointer-events-none absolute inset-y-0 w-px bg-primary" style={{ left: snapAt * pps }} />}
            <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-bad" style={{ left: outT * pps }} data-testid="timeline-head" />
          </div>
        </div>
      </div>
    </div>
  );
}
