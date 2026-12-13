"use client";
/**
 * The «Видео» row of the timeline (owner 13.12): the kept pieces of the main clip in output order, thumbnails over the sound wave, a
 * cut line between pieces. Drag a piece edge to take frames away or bring them back (frame accurate); click a piece to pick it, drag
 * across the row to mark a range; Delete (or «Вырезать» in the side pane) cuts what is picked — frames go even where no caption is.
 * Everything changes `doc.cuts` only, so captions, own material and plaques follow. Light on a 2-core laptop: one canvas as wide as
 * the visible part of the row (redrawn on scroll, zoom and new thumbnails), piece boxes only for what is in view.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import clsx from "clsx";
import { projectInterval, type TimeMap } from "@/lib/montage/time-map";
import type { MontageDoc } from "@/lib/video-editor/doc";
import type { TlRef } from "@/lib/video-editor/timeline";
import { outputRangeToSource, parseVideoKey, trimPiece, videoKey, videoPieces, type VideoPiece } from "@/lib/video-editor/video-row";
import { filmstripFor, PEAKS_PER_SEC, thumbIndex, wavePeaks, type Filmstrip } from "@/lib/video-editor/client/filmstrip";
import type { DecodedAudio } from "@/lib/video-editor/client/media";
import { t as tl } from "@/i18n";

const WAVE_H = 16;
const DRAG_PX = 4;

type Props = {
  doc: MontageDoc; timeMap: TimeMap; pps: number; scroller: RefObject<HTMLDivElement | null>; visibleW: () => number;
  selected: TlRef | null; onSelect: (r: TlRef | null) => void; onSeekOutput: (o: number) => void;
  onLive: (d: MontageDoc) => void; onCommit: (before: MontageDoc) => void; canWrite: boolean;
  videoUrl?: string | null; audio?: DecodedAudio | null;
};
type Trim = { piece: VideoPiece; edge: "l" | "r"; x0: number; before: MontageDoc };
type Mark = { x0: number; t0: number; t1: number; moved: boolean };

export function VideoRow({ doc, timeMap, pps, scroller, visibleW, selected, onSelect, onSeekOutput, onLive, onCommit, canWrite, videoUrl, audio }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const lane = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 0 });
  const [tick, setTick] = useState(0);
  const [mark, setMark] = useState<Mark | null>(null);
  const trim = useRef<Trim | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const pieces = useMemo(() => videoPieces(doc, timeMap), [doc, timeMap]);
  const peaks = useMemo(() => (audio ? wavePeaks(audio) : null), [audio]);
  const strip = useMemo<Filmstrip | null>(() => (videoUrl && typeof document !== "undefined" ? filmstripFor(videoUrl, doc.duration) : null), [videoUrl, doc.duration]);

  // the visible part of the row follows the scroller (one animation frame per change)
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let raf = 0;
    const read = () => { raf = 0; setView((v) => (v.left === el.scrollLeft && v.width === visibleW() ? v : { left: el.scrollLeft, width: visibleW() })); };
    const later = () => { if (!raf) raf = requestAnimationFrame(read); };
    read();
    el.addEventListener("scroll", later, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(later) : null;
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", later); ro?.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [scroller, visibleW]);
  // a new thumbnail → one redraw per frame at most
  useEffect(() => {
    if (!strip) return;
    let raf = 0;
    const off = strip.onChange(() => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; setTick((n) => n + 1); }); });
    return () => { off(); if (raf) cancelAnimationFrame(raf); };
  }, [strip]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !view.width) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const H = c.parentElement?.clientHeight ?? 56;
    const W = Math.ceil(view.width);
    if (c.width !== W * dpr || c.height !== H * dpr) { c.width = W * dpr; c.height = H * dpr; c.style.width = `${W}px`; c.style.height = `${H}px`; }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const thumbH = H - WAVE_H - 4;
    const tileW = Math.max(10, thumbH * (strip?.aspect ?? 9 / 16));
    const missing: number[] = [];
    for (const p of pieces) {
      const x0 = p.outputStart * pps - view.left, x1 = p.outputEnd * pps - view.left;
      if (x1 < 0 || x0 > W) continue;
      const a = Math.max(0, x0), b = Math.min(W, x1);
      ctx.save();
      ctx.beginPath(); ctx.rect(a, 2, b - a, thumbH); ctx.clip();
      ctx.fillStyle = "#2b2f35"; ctx.fillRect(a, 2, b - a, thumbH);
      if (strip) {
        for (let x = x0 + Math.floor(Math.max(0, -x0) / tileW) * tileW; x < b; x += tileW) {
          const src = p.sourceStart + ((x + tileW / 2 + view.left) / pps - p.outputStart);
          const i = thumbIndex(Math.min(p.sourceEnd, src), strip.step), img = strip.get(i);
          if (img) ctx.drawImage(img, x, 2, tileW, thumbH); else missing.push(i);
        }
      }
      ctx.restore();
      if (peaks) {
        ctx.fillStyle = "rgba(79, 123, 255, 0.85)";
        const mid = H - 2 - WAVE_H / 2;
        for (let x = Math.floor(a); x < b; x++) {
          const s = p.sourceStart + ((x + view.left) / pps - p.outputStart);
          const k0 = Math.max(0, Math.floor(s * PEAKS_PER_SEC)), k1 = Math.min(peaks.length, Math.max(k0 + 1, Math.ceil((s + 1 / pps) * PEAKS_PER_SEC)));
          let m = 0;
          for (let k = k0; k < k1; k++) if (peaks[k] > m) m = peaks[k];
          const h = Math.max(1, Math.min(1, m * 1.6) * WAVE_H);
          ctx.fillRect(x, mid - h / 2, 1, h);
        }
      }
    }
    if (missing.length) strip?.want([...new Set(missing)]);
  }, [pieces, pps, view, strip, peaks, tick]);

  const outAt = (clientX: number) => {
    const r = lane.current?.getBoundingClientRect();
    return r ? Math.max(0, Math.min(timeMap.outputDuration, (clientX - r.left) / pps)) : 0;
  };
  const pieceAt = (o: number) => pieces.find((p) => o >= p.outputStart && o < p.outputEnd) ?? pieces.at(-1);

  const beginTrim = (e: React.PointerEvent, piece: VideoPiece, edge: "l" | "r") => {
    e.stopPropagation();
    if (!canWrite) return;
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* pointer gone */ }
    trim.current = { piece, edge, x0: e.clientX, before: docRef.current };
    onSelect({ kind: "video", key: videoKey(piece.sourceStart, piece.sourceEnd) });
  };
  const moveTrim = (e: React.PointerEvent) => {
    const d = trim.current;
    if (!d) return;
    const from = d.edge === "l" ? d.piece.sourceStart : d.piece.sourceEnd;
    const cuts = trimPiece(d.before, d.piece, d.edge, from + (e.clientX - d.x0) / pps);
    onLive(cuts ? { ...d.before, cuts } : d.before);
  };
  const endTrim = () => {
    const d = trim.current;
    trim.current = null;
    if (!d) return;
    if (docRef.current !== d.before) {
      onCommit(d.before);
      // the trimmed piece stays picked under its new edges
      const m = docRef.current.cuts;
      const kept = videoPieces({ ...docRef.current, cuts: m }).find((p) => (d.edge === "l" ? Math.abs(p.sourceEnd - d.piece.sourceEnd) < 1e-3 : Math.abs(p.sourceStart - d.piece.sourceStart) < 1e-3));
      if (kept) onSelect({ kind: "video", key: videoKey(kept.sourceStart, kept.sourceEnd) });
    }
  };

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* pointer gone */ }
    const o = outAt(e.clientX);
    setMark({ x0: e.clientX, t0: o, t1: o, moved: false });
  };
  const move = (e: React.PointerEvent) => {
    if (!mark) return;
    const moved = mark.moved || Math.abs(e.clientX - mark.x0) > DRAG_PX;
    setMark({ ...mark, t1: outAt(e.clientX), moved });
  };
  const up = () => {
    const m = mark;
    setMark(null);
    if (!m) return;
    if (!m.moved) {
      // a click: the playhead goes there and the piece under it is picked
      onSeekOutput(m.t0);
      const p = pieceAt(m.t0);
      if (p) onSelect({ kind: "video", key: videoKey(p.sourceStart, p.sourceEnd) });
      return;
    }
    const r = outputRangeToSource(timeMap, m.t0, m.t1);
    if (r) { onSelect({ kind: "video", key: videoKey(r.start, r.end) }); onSeekOutput(Math.min(m.t0, m.t1)); }
  };

  // what is picked, in output seconds (a source range may span several pieces)
  const picked = useMemo(() => {
    if (mark?.moved) return [{ start: Math.min(mark.t0, mark.t1), end: Math.max(mark.t0, mark.t1) }];
    if (selected?.kind !== "video") return [];
    const r = parseVideoKey(selected.key);
    if (!r) return [];
    try { return projectInterval(timeMap, Math.max(0, r.start), Math.min(timeMap.sourceDuration, r.end)); } catch { return []; }
  }, [selected, timeMap, mark]);
  const lo = view.left / pps - 1, hi = (view.left + view.width) / pps + 1;

  return (
    <div className="tl-lane tl-video" data-lane="video" ref={lane} data-testid="tl-video-row" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setMark(null)}
      title={tl("montage.vrow.hint")}>
      <canvas ref={canvas} className="tl-vcanvas" style={{ left: view.left }} aria-hidden="true" />
      {pieces.filter((p) => p.outputEnd >= lo && p.outputStart <= hi).map((p) => (
        <div key={`${p.sourceStart}`} className="tl-vpiece" style={{ left: p.outputStart * pps, width: Math.max(2, (p.outputEnd - p.outputStart) * pps) }} data-testid="tl-video-piece"
          aria-label={tl("montage.vrow.piece", { start: p.outputStart.toFixed(1), end: p.outputEnd.toFixed(1) })}>
          {canWrite && <>
            <i className="h l" data-testid="tl-video-trim-l" title={tl("montage.vrow.trimTip")} onPointerDown={(e) => beginTrim(e, p, "l")} onPointerMove={moveTrim} onPointerUp={endTrim} onPointerCancel={endTrim} />
            <i className="h r" data-testid="tl-video-trim-r" title={tl("montage.vrow.trimTip")} onPointerDown={(e) => beginTrim(e, p, "r")} onPointerMove={moveTrim} onPointerUp={endTrim} onPointerCancel={endTrim} />
          </>}
        </div>
      ))}
      {picked.map((r, i) => <div key={i} className={clsx("tl-vsel", mark?.moved && "marking")} style={{ left: r.start * pps, width: Math.max(2, (r.end - r.start) * pps) }} data-testid="tl-video-sel" />)}
    </div>
  );
}
