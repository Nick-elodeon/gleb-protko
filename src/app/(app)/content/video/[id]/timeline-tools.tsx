"use client";
/**
 * The bar under the timeline: graphics, own material, a cut between two marks, «без титров здесь», a zoom, music quieter here,
 * delete the selected item, and the music volume / mute at hand. Everything is put at the playhead and is one undo step.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { DEFAULT_MUSIC, type MontageDoc, type MontageInsert } from "@/lib/video-editor/doc";
import { cutRange, rangeAt, removeItem, type TlRef } from "@/lib/video-editor/timeline";
import { t as tl } from "@/i18n";
import type { Ed } from "./ed";
import { GraphicsMenu } from "./graphics-menu";

const INSERT_SEC = 3;
let seq = 0;
const newId = (p: string) => `${p}-${Date.now().toString(36)}${(seq++).toString(36)}`;

export function TimelineTools({ ed, selected, setSelected, onGraphicAdded }: { ed: Ed; selected: TlRef | null; setSelected: (r: TlRef | null) => void; onGraphicAdded: () => void }) {
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [picker, setPicker] = useState(false);
  const { proj } = ed;
  const music = proj.music;
  const lastVolume = useRef(music?.volume || DEFAULT_MUSIC.volume);
  if (music?.volume) lastVolume.current = music.volume;
  if (!ed.canWrite) return null;
  const at = rangeAt(ed.t, proj.duration, 2.5);

  const cut = () => {
    if (markIn === null) { setMarkIn(ed.t); return; }
    const cuts = cutRange(proj, markIn, ed.t);
    setMarkIn(null);
    if (!cuts) { ed.say(tl("montage.tl.cutNothing"), "info"); return; }
    ed.setProj((p) => ({ ...p, cuts }));
    ed.say(tl("montage.tl.cutDone"), "ok");
  };
  const sel = selected;
  const selInsert = sel?.kind === "insert" ? proj.inserts?.find((x) => x.id === sel.key) : undefined;
  const selDip = sel?.kind === "dip" ? proj.musicDips?.[Number(sel.key)] : undefined;

  return (
    <div className="space-y-2" data-testid="timeline-tools">
      <div className="flex flex-wrap items-center gap-1.5">
        <GraphicsMenu ed={ed} onAdded={onGraphicAdded} />
        <button type="button" className="btn-ghost min-h-[40px]" onClick={() => setPicker(true)} data-testid="add-insert"><Icon name="plus" className="mr-1 inline h-4 w-4" />{tl("montage.ins.add")}</button>
        <button type="button" className="btn-ghost min-h-[40px]" onClick={cut} data-testid="tl-cut" aria-pressed={markIn !== null}>
          ✂ {markIn === null ? tl("montage.tl.markIn") : `${tl("montage.tl.cutTo")} (${markIn.toFixed(1)}–${ed.t.toFixed(1)})`}
        </button>
        {markIn !== null && <button type="button" className="btn-quiet min-h-[40px]" onClick={() => setMarkIn(null)}>{tl("montage.tl.cutCancel")}</button>}
        <button type="button" className="btn-ghost min-h-[40px]" data-testid="tl-quiet" onClick={() => { ed.setProj((p) => ({ ...p, captionOff: [...p.captionOff, at].sort((a, b) => a.start - b.start) })); setSelected({ kind: "quiet", key: String([...proj.captionOff, at].sort((a, b) => a.start - b.start).indexOf(at)) }); }}>{tl("montage.tl.quietHere")}</button>
        <button type="button" className="btn-ghost min-h-[40px]" data-testid="tl-zoom" onClick={() => ed.setProj((p) => ({ ...p, zooms: [...p.zooms, { ...rangeAt(ed.t, p.duration, 2), scale: 1.04 }] }))}>{tl("montage.tl.zoomHere")}</button>
        {music && <button type="button" className="btn-ghost min-h-[40px]" data-testid="tl-dip" onClick={() => { const n = (proj.musicDips ?? []).length; ed.setProj((p) => ({ ...p, musicDips: [...(p.musicDips ?? []), { ...rangeAt(ed.t, p.duration, 3), level: 0.2 }] })); setSelected({ kind: "dip", key: String(n) }); }}>{tl("montage.tl.dipHere")}</button>}
        {sel && sel.kind !== "card" && (
          <button type="button" className="btn-quiet min-h-[40px] text-bad-text" data-testid="tl-remove" onClick={() => { ed.setProj((p) => removeItem(p as never, sel) as MontageDoc); setSelected(null); }}>{tl("montage.tl.remove")}</button>
        )}
      </div>
      {music && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="tl-music">
          <span className="text-xs font-semibold">{tl("montage.tl.musicVolume")}</span>
          <input type="range" className="h-6 w-32 accent-primary" min={0} max={1} step={0.05} value={music.volume} aria-label={tl("montage.tl.musicVolume")}
            onChange={(e) => ed.setProj((p) => ({ ...p, music: { ...p.music!, volume: Number(e.target.value) } }))} />
          <span className="w-9 text-xs tabular-nums text-muted">{Math.round(music.volume * 100)}%</span>
          <button type="button" className="btn-quiet min-h-[36px] text-xs" onClick={() => ed.setProj((p) => ({ ...p, music: { ...p.music!, volume: p.music!.volume > 0 ? 0 : lastVolume.current } }))}>
            {music.volume > 0 ? tl("montage.tl.musicMute") : tl("montage.tl.musicOn")}</button>
        </div>
      )}
      {selDip && (
        <label className="flex flex-wrap items-center gap-2 text-sm" data-testid="tl-dip-level">{tl("montage.tl.dipLevel")}
          <input type="range" className="h-6 w-32 accent-primary" min={0} max={1} step={0.05} value={selDip.level}
            onChange={(e) => { const lv = Number(e.target.value), k = Number(sel!.key); ed.setProj((p) => ({ ...p, musicDips: (p.musicDips ?? []).map((d, i) => (i === k ? { ...d, level: lv } : d)) })); }} />
          <span className="text-xs tabular-nums text-muted">{Math.round(selDip.level * 100)}%</span>
        </label>
      )}
      {selInsert && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="font-semibold">{tl("montage.ins.selected", { name: selInsert.name })}</span>
          <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={!!selInsert.mute}
            onChange={(e) => ed.setProj((p) => ({ ...p, inserts: (p.inserts ?? []).map((x) => (x.id === selInsert.id ? { ...x, mute: e.target.checked || undefined } : x)) }))} />{tl("montage.tl.insertMute")}</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={!!selInsert.fade} data-testid="insert-fade"
            onChange={(e) => ed.setProj((p) => ({ ...p, inserts: (p.inserts ?? []).map((x) => (x.id === selInsert.id ? { ...x, fade: e.target.checked || undefined } : x)) }))} />{tl("montage.ins.fade")}</label>
          {selInsert.kind === "video" && selInsert.srcDur !== undefined && selInsert.srcDur - (selInsert.end - selInsert.start) > 0.05 && (
            // slip: which part of its clip the b-roll shows (its place and length on the timeline stay)
            <label className="flex items-center gap-2">{tl("montage.ins.slip")}
              <input type="range" className="h-6 w-32 accent-primary" min={0} max={+(selInsert.srcDur - (selInsert.end - selInsert.start)).toFixed(2)} step={0.05} value={selInsert.from ?? 0} data-testid="insert-slip"
                onChange={(e) => { const from = Number(e.target.value); ed.setProj((p) => ({ ...p, inserts: (p.inserts ?? []).map((x) => (x.id === selInsert.id ? { ...x, from } : x)) })); ed.seekSource(selInsert.start + 0.05); }} />
            </label>
          )}
          <span className="text-xs text-muted">{tl("montage.ins.dragHint")}</span>
        </div>
      )}
      {picker && <InsertPicker ed={ed} onClose={() => setPicker(false)} onPick={(x) => { setPicker(false); ed.setProj((p) => ({ ...p, inserts: [...(p.inserts ?? []), x] })); setSelected({ kind: "insert", key: x.id }); ed.seekSource(x.start + 0.1); ed.say(tl("montage.ins.added", { name: x.name }), "ok"); }} />}
    </div>
  );
}

type Card = { id: string; kind: string; business: string | null; title: string | null; assetId: string | null; thumb: string | null; consent: { organic: string } };

/** Photos and videos of THIS business (and common ones) that may be used in posts. */
function InsertPicker({ ed, onClose, onPick }: { ed: Ed; onClose: () => void; onPick: (x: MontageInsert) => void }) {
  const [items, setItems] = useState<Card[] | null>(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<"video" | "photo">("video");
  const [chosen, setChosen] = useState<Card | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null); setError("");
    fetch(`/api/pool?biz=${ed.project.business}&kind=${kind}&limit=60`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { items: Card[] }) => { if (live) setItems(j.items.filter((m) => m.assetId && (!m.business || m.business === ed.project.business) && m.consent.organic === "ok")); })
      .catch(() => { if (live) setError(tl("montage.ins.error")); });
    return () => { live = false; };
  }, [ed.project.business, kind]);
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; addEventListener("keydown", esc); return () => removeEventListener("keydown", esc); }, [onClose]);
  const r = rangeAt(ed.t, ed.proj.duration, INSERT_SEC);
  if (chosen) return <BrollFrom ed={ed} card={chosen} onBack={() => setChosen(null)} onPick={onPick} />;
  return (
    <div className="rounded-xl border border-line bg-white p-3 shadow-lg" role="dialog" aria-label={tl("montage.ins.title", { biz: ed.project.businessName })} data-testid="insert-picker">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="flex-1 text-sm font-bold">{tl("montage.ins.title", { biz: ed.project.businessName })}</h4>
        {(["video", "photo"] as const).map((k) => <button key={k} type="button" aria-pressed={kind === k} className={kind === k ? "chip bg-ink text-white" : "chip border border-line"} onClick={() => setKind(k)}>{k === "video" ? tl("montage.ins.video") : tl("montage.ins.photo")}</button>)}
        <button type="button" className="btn-quiet !px-1.5" aria-label={tl("montage.ins.close")} onClick={onClose}><Icon name="x" className="h-4 w-4" /></button>
      </div>
      <p className="mt-1 text-xs text-muted">{tl("montage.ins.hint", { s: (r.end - r.start).toFixed(1) })}</p>
      {error ? <p role="alert" className="mt-2 text-sm text-bad-text">{error}</p> : !items ? <p className="mt-2 text-sm text-muted" role="status">{tl("montage.ins.loading")}</p> : !items.length ? <p className="mt-2 text-sm text-muted">{tl("montage.ins.empty")}</p> : (
        <ul className="mt-2 grid max-h-[300px] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
          {items.map((m) => (
            <li key={m.id}>
              <button type="button" className="block w-full overflow-hidden rounded-lg border border-line text-left hover:border-primary focus-visible:border-primary"
                onClick={() => (m.kind === "photo"
                  ? onPick({ id: newId("ins"), assetId: m.assetId!, kind: "photo", name: (m.title || tl("montage.ins.photo")).slice(0, 200), start: r.start, end: r.end, fade: true })
                  : setChosen(m))}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {m.thumb ? <img src={m.thumb} alt="" className="aspect-[9/16] w-full bg-stone object-cover" loading="lazy" /> : <div className="aspect-[9/16] w-full bg-stone" />}
                <span className="block truncate px-1.5 py-1 text-micro">{m.title || "—"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A video from «Материалы» as b-roll: the person finds the moment in the clip (its own player) and the length; the server cuts a short
 * clip with spare picture around it (the 1.5 GB original never goes into the export), and it lands at the playhead as a layer.
 */
function BrollFrom({ ed, card, onBack, onPick }: { ed: Ed; card: Card; onBack: () => void; onPick: (x: MontageInsert) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [len, setLen] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const at = ed.t;
  const add = async () => {
    setBusy(true); setError("");
    try {
      const res = await fetch(`/api/video/projects/${ed.project.id}/broll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assetId: card.assetId, start: ref.current?.currentTime ?? 0, len }) });
      const j = await res.json().catch(() => ({})) as { assetId?: string; from?: number; srcDur?: number; name?: string; len?: number; error?: string };
      if (!res.ok || !j.assetId) throw new Error(j.error || tl("montage.ins.clipFailed"));
      const r = rangeAt(at, ed.proj.duration, j.len ?? len);
      onPick({ id: newId("ins"), assetId: j.assetId, kind: "video", name: (j.name ?? card.title ?? tl("montage.ins.video")).slice(0, 200), start: r.start, end: r.end, from: j.from ?? 0, ...(j.srcDur ? { srcDur: j.srcDur } : {}), fade: true });
    } catch (e) { setError(e instanceof Error ? e.message : tl("montage.ins.clipFailed")); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-xl border border-line bg-white p-3 shadow-lg" role="dialog" aria-label={tl("montage.ins.fromTitle")} data-testid="broll-from">
      <div className="flex items-center gap-2">
        <button type="button" className="btn-quiet !px-1.5" onClick={onBack} disabled={busy}>← {tl("montage.ins.back")}</button>
        <h4 className="flex-1 truncate text-sm font-bold">{card.title || tl("montage.ins.video")}</h4>
      </div>
      <p className="mt-1 text-xs text-muted">{tl("montage.ins.fromHint", { at: at.toFixed(1) })}</p>
      {/* the material's own player: the person scrubs to the moment the b-roll starts with */}
      <video ref={ref} src={`/api/pool/${card.assetId}/original`} className="mx-auto mt-2 max-h-[320px] rounded-lg bg-ink" controls playsInline muted preload="metadata" />
      <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={tl("montage.ins.len")}>
        <span className="text-xs font-semibold">{tl("montage.ins.len")}</span>
        {[2, 3, 4, 5].map((n) => <button key={n} type="button" aria-pressed={len === n} disabled={busy} className={len === n ? "chip bg-ink text-white" : "chip border border-line"} onClick={() => setLen(n)}>{tl("montage.ins.sec", { n })}</button>)}
        <button type="button" className="btn-primary min-h-[40px]" disabled={busy} onClick={() => void add()} data-testid="broll-add">{busy ? tl("montage.ins.preparing") : tl("montage.ins.addHere")}</button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-bad-text">{error}</p>}
    </div>
  );
}
