"use client";
import type { MontageProject } from "@/lib/montage/types";
import type { TimeMap } from "@/lib/montage/time-map";

/** Source-time strip: cuts (grey), plaques (accent), zooms, playhead. Click to seek. */
export function Timeline({ mp, map, t, duration, onSeek }: { mp: MontageProject; map: TimeMap | null; t: number; duration: number; onSeek: (s: number) => void }) {
  const pct = (s: number) => `${Math.max(0, Math.min(100, (s / duration) * 100))}%`;
  void map;
  return (
    <div className="relative h-9 cursor-pointer select-none overflow-hidden rounded-lg bg-stone-2" role="slider" tabIndex={0} aria-label="Шкала времени исходника" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(t)}
      data-testid="timeline"
      onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(((e.clientX - r.left) / r.width) * duration); }}
      onKeyDown={(e) => { if (e.key === "ArrowRight") onSeek(t + 1); if (e.key === "ArrowLeft") onSeek(t - 1); }}>
      {mp.words.map((w) => <span key={w.id} className="absolute top-[14px] h-2 rounded-sm bg-ink/25" style={{ left: pct(w.start), width: `max(1px, ${(((w.end - w.start) / duration) * 100).toFixed(2)}%)` }} />)}
      {mp.overlays.map((o) => <span key={o.id} title={o.text.replace(/\n/g, " ")} className="absolute top-0 h-[10px] rounded-sm bg-primary/80" style={{ left: pct(o.start), width: `max(2px, ${(((o.end - o.start) / duration) * 100).toFixed(2)}%)` }} />)}
      {(mp.anims ?? []).map((a) => <span key={a.name} title={a.label} data-testid="timeline-anim" className="absolute top-0 h-[10px] rounded-sm bg-[#4F7BFF]" style={{ left: pct(a.start), width: `max(2px, ${(((a.end - a.start) / duration) * 100).toFixed(2)}%)` }} />)}
      {mp.zooms.map((z, i) => <span key={i} className="absolute bottom-0 h-[5px] rounded-sm bg-warn/80" style={{ left: pct(z.start), width: `max(2px, ${(((z.end - z.start) / duration) * 100).toFixed(2)}%)` }} />)}
      {(mp.cuts ?? []).map((c) => <span key={c.id ?? c.start} title={c.reason} className="absolute inset-y-0 bg-ink/55" style={{ left: pct(c.start), width: `max(2px, ${(((c.end - c.start) / duration) * 100).toFixed(2)}%)`, backgroundImage: "repeating-linear-gradient(45deg,transparent 0 3px,rgba(255,255,255,.25) 3px 5px)" }} />)}
      <span className="absolute inset-y-0 w-0.5 bg-bad" style={{ left: pct(t) }} />
    </div>
  );
}
