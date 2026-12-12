"use client";
/**
 * Timeline tools and the selection inspector (07.12 screen parity with Social Assist):
 *  — `TimelineToolbar`: the add buttons in the timeline header (SA `tools`: graphics, zoom, no captions; panel adds own material,
 *    a cut between two marks, music quieter here). Everything is put at the playhead and is one undo step.
 *  — `SelectionInspector`: what is picked on the timeline, in the side column (SA `timelineOnly` pane and the caption row
 *    inspector): a caption card (words, accent, split, merge, look, hide), b-roll (sound, fade, which part of the clip), a zoom
 *    (strength), a caption pause, a music dip (level). «Назад к списку» returns to the tab.
 *  — `InsertPicker`: photos and videos of THIS business from «Материалы» (modal over the editor).
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { DEFAULT_MUSIC, type MontageDoc, type MontageInsert } from "@/lib/video-editor/doc";
import { cutRange, rangeAt, type TlRef } from "@/lib/video-editor/timeline";
import { hideCard, removeTimelineItem } from "@/lib/video-editor/editor-ui";
import { montageInsertAllowed, type GateCode } from "@/lib/pool/gate-text";
import { mergeWithNext, splitCard } from "@/lib/montage/grouping";
import { loadGlossary, recordCorrection, saveGlossary } from "@/lib/montage/glossary";
import { isPunchZoom, MAX_ZOOM, PUNCH_MAX, PUNCH_MIN } from "@/lib/montage/zoom";
import { t as tl } from "@/i18n";
import { LangPairPicker } from "../lang-pair";
import type { Ed } from "./ed";
import { GraphicsMenu } from "./graphics-menu";
import { clock } from "./util";

const INSERT_SEC = 3;
let seq = 0;
const newId = (p: string) => `${p}-${Date.now().toString(36)}${(seq++).toString(36)}`;
/** id of a new own-material insert (a file dropped on the editor or picked in «Свой материал»). */
export const newInsertId = () => newId("ins");

/** The add buttons of the timeline header. `gfx` is the graphics menu state (the empty plaques lane opens it too). */
export function TimelineToolbar({ ed, setSelected, onGraphicAdded, gfxOpen, setGfxOpen, onAddInsert }: {
  ed: Ed; setSelected: (r: TlRef | null) => void; onGraphicAdded: () => void; gfxOpen: boolean; setGfxOpen: (v: boolean) => void; onAddInsert: () => void;
}) {
  const [markIn, setMarkIn] = useState<number | null>(null);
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
  return (
    <>
      <GraphicsMenu ed={ed} onAdded={onGraphicAdded} open={gfxOpen} onOpenChange={setGfxOpen} />
      <button type="button" className="btn-ghost" onClick={onAddInsert} data-testid="add-insert" title={tl("montage.ins.addTip")}><Icon name="image" className="mr-1 inline h-4 w-4" />{tl("montage.ins.add")}</button>
      <button type="button" className="btn-ghost" onClick={cut} data-testid="tl-cut" aria-pressed={markIn !== null} title={tl("montage.tl.cutTip")}>
        ✂ {markIn === null ? tl("montage.tl.markIn") : `${tl("montage.tl.cutTo")} (${markIn.toFixed(1)}–${ed.t.toFixed(1)})`}
      </button>
      {markIn !== null && <button type="button" className="btn-quiet" onClick={() => setMarkIn(null)}>{tl("montage.tl.cutCancel")}</button>}
      <button type="button" className="btn-ghost" data-testid="tl-zoom" title={tl("montage.tl.zoomTip")} onClick={() => { const n = proj.zooms.length; ed.setProj((p) => ({ ...p, zooms: [...p.zooms, { ...rangeAt(ed.t, p.duration, 2.5), scale: 1.04 }] })); setSelected({ kind: "zoom", key: String(n) }); }}>{tl("montage.tl.zoomHere")}</button>
      <button type="button" className="btn-ghost" data-testid="tl-quiet" title={tl("montage.tl.quietTip")} onClick={() => { const next = [...proj.captionOff, at].sort((a, b) => a.start - b.start); ed.setProj((p) => ({ ...p, captionOff: [...p.captionOff, at].sort((a, b) => a.start - b.start) })); setSelected({ kind: "quiet", key: String(next.indexOf(at)) }); }}>{tl("montage.tl.quietHere")}</button>
      {music && <button type="button" className="btn-ghost" data-testid="tl-dip" onClick={() => { const n = (proj.musicDips ?? []).length; ed.setProj((p) => ({ ...p, musicDips: [...(p.musicDips ?? []), { ...rangeAt(ed.t, p.duration, 3), level: 0.2 }] })); setSelected({ kind: "dip", key: String(n) }); }}>{tl("montage.tl.dipHere")}</button>}
      {music && <button type="button" className="btn-quiet" data-testid="tl-music-mute" aria-pressed={music.volume === 0} title={`${tl("montage.tl.musicVolume")}: ${Math.round(music.volume * 100)}%`} onClick={() => ed.setProj((p) => ({ ...p, music: { ...p.music!, volume: p.music!.volume > 0 ? 0 : lastVolume.current } }))}>
        {music.volume > 0 ? tl("montage.tl.musicMute") : tl("montage.tl.musicOn")}</button>}
    </>
  );
}

/** The inspector of a timeline selection (null when nothing that has one is picked). */
export function SelectionInspector({ ed, selected, onClose }: { ed: Ed; selected: TlRef; onClose: () => void }) {
  const { proj } = ed;
  const off = !ed.canWrite;
  // one step: a removed punch zoom is remembered in the document (SA removedPunches), undo forgets it with it
  const remove = () => { ed.setProj((p) => removeTimelineItem(p, selected)); onClose(); };
  const del = !off && selected.kind !== "card" && (
    <div className="ed-insp-actions"><button type="button" className="btn-quiet del" onClick={remove} data-testid="tl-remove"><Icon name="x" className="mr-1 inline h-4 w-4" />{tl("montage.tl.remove")}</button></div>
  );
  const head = (title: string, range?: { start: number; end: number }) => (
    <>
      <button type="button" className="btn-quiet ed-pane-back" onClick={onClose} data-testid="insp-back">← {tl("montage.insp.back")}</button>
      <h3>{title}</h3>
      {range && <p className="text-xs tabular-nums text-muted">{clock(range.start)} – {clock(range.end)} · {(range.end - range.start).toFixed(1)} {tl("montage.tl.sec")}</p>}
    </>
  );
  if (selected.kind === "card") {
    const card = proj.cards.find((c) => c.id === selected.key);
    if (!card) return null;
    return <div className="ed-insp" data-testid="insp-card">{head(tl("montage.insp.card"), card)}<CardInspector ed={ed} cardId={card.id} /></div>;
  }
  if (selected.kind === "insert") {
    const x = proj.inserts?.find((i) => i.id === selected.key);
    if (!x) return null;
    const patch = (fn: (i: MontageInsert) => MontageInsert) => ed.setProj((p) => ({ ...p, inserts: (p.inserts ?? []).map((i) => (i.id === x.id ? fn(i) : i)) }));
    return (
      <div className="ed-insp" data-testid="insp-insert">
        {head(tl("montage.ins.selected", { name: x.name }), x)}
        <section className="grp"><h4>{tl("montage.insp.sound")}</h4>
          <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={!!x.mute} disabled={off} onChange={(e) => patch((i) => ({ ...i, mute: e.target.checked || undefined }))} />{tl("montage.tl.insertMute")}</label>
          <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={!!x.fade} disabled={off} data-testid="insert-fade" onChange={(e) => patch((i) => ({ ...i, fade: e.target.checked || undefined }))} />{tl("montage.ins.fade")}</label>
        </section>
        {x.kind === "video" && x.srcDur !== undefined && x.srcDur - (x.end - x.start) > 0.05 && (
          // slip: which part of its clip the b-roll shows (its place and length on the timeline stay)
          <section className="grp"><h4>{tl("montage.ins.slip")}</h4>
            <input type="range" className="w-full accent-primary" min={0} max={+(x.srcDur - (x.end - x.start)).toFixed(2)} step={0.05} value={x.from ?? 0} disabled={off} data-testid="insert-slip" aria-label={tl("montage.ins.slip")}
              onChange={(e) => { const from = Number(e.target.value); patch((i) => ({ ...i, from })); ed.seekSource(x.start + 0.05); }} />
          </section>
        )}
        <p className="text-xs text-muted">{tl("montage.ins.dragHint")}</p>
        {del}
      </div>
    );
  }
  if (selected.kind === "dip") {
    const k = Number(selected.key), d = proj.musicDips?.[k];
    if (!d) return null;
    return (
      <div className="ed-insp" data-testid="insp-dip">
        {head(tl("montage.tl.dipLevel"), d)}
        <label className="flex flex-col gap-1 text-sm" data-testid="tl-dip-level">{Math.round(d.level * 100)}%
          <input type="range" className="w-full accent-primary" min={0} max={1} step={0.05} value={d.level} disabled={off} aria-label={tl("montage.tl.dipLevel")}
            onChange={(e) => { const lv = Number(e.target.value); ed.setProj((p) => ({ ...p, musicDips: (p.musicDips ?? []).map((x, i) => (i === k ? { ...x, level: lv } : x)) })); }} /></label>
        {del}
      </div>
    );
  }
  if (selected.kind === "zoom") {
    const k = Number(selected.key), z = proj.zooms[k];
    if (!z) return null;
    const punch = isPunchZoom(z);
    return (
      <div className="ed-insp" data-testid="insp-zoom">
        {head(punch ? tl("montage.insp.zoomPunch") : tl("montage.insp.zoom"), z)}
        <label className="flex flex-col gap-1 text-sm">{tl("montage.insp.zoomStrength", { scale: z.scale.toFixed(2) })}
          <input type="range" className="w-full accent-primary" min={punch ? PUNCH_MIN : 1} max={punch ? PUNCH_MAX : MAX_ZOOM} step={0.005} value={z.scale} disabled={off} data-testid="zoom-strength"
            onChange={(e) => { const scale = Number(e.target.value); ed.setProj((p) => ({ ...p, zooms: p.zooms.map((x, i) => (i === k ? { ...x, scale } : x)) })); }} /></label>
        <p className="text-xs text-muted">{punch ? tl("montage.insp.zoomPunchHint") : tl("montage.insp.zoomHint")}</p>
        {del}
      </div>
    );
  }
  if (selected.kind === "quiet") {
    const r = proj.captionOff[Number(selected.key)];
    if (!r) return null;
    return <div className="ed-insp" data-testid="insp-quiet">{head(tl("montage.insp.quiet"), r)}<p className="text-xs text-muted">{tl("montage.insp.quietHint")}</p>{del}</div>;
  }
  return null;
}

/**
 * SA «Титры» list (`leftTab === 'cards'`): a row per caption card (time + words; the live one marked, a hidden one dimmed), the
 * inspector opens under the picked row (the same as a pick on the timeline), «Сделать титры заново», and the empty state with
 * «Сделать титры» / «Автомонтаж». «Язык видео» / «Язык титров» sit right above «Сделать титры» and «Сделать титры заново» (owner 08.12).
 */
export function CaptionList({ ed, selected, onSelect, onRedo, onMake, onAuto }: { ed: Ed; selected: string | null; onSelect: (id: string | null) => void; onRedo: () => void; onMake: () => void; onAuto: () => void }) {
  const { proj } = ed;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selected) list.current?.querySelector(`[data-card="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" }); }, [selected]);
  // SA: «Сделать титры заново» whenever there are words (also when every card is gone)
  // P0-4 (09.12): this pair is the editor's ONLY language control. With captions on screen «Язык титров» switches/translates the ready
  // captions at once; a new «Язык видео» needs «Сделать титры заново» (said under the switches). While the gate card over the frame is
  // open («Только титры» without languages), the pair lives there and this list only points to it.
  const gateUp = ed.capOnly === "gate";
  const langs = <LangPairPicker value={ed.langPair} onChange={ed.setLangPair} disabled={ed.asr.busy || !ed.canWrite} />;
  const spoken = proj.speechLanguage;
  const speechChanged = proj.words.length > 0 && !!spoken && ed.langPair.speech !== spoken;
  const redo = ed.canWrite && proj.words.length > 0 && <div className="ed-list-tools flex-col !items-start gap-2" data-testid="caption-langs">{langs}
    <p className={speechChanged ? "text-xs font-semibold text-warn-text" : "text-xs text-muted"} role={speechChanged ? "status" : undefined} data-testid="caption-langs-hint">
      {speechChanged ? tl("montage.editor.wp2.langs.speechChanged", { lang: ed.langPair.speech.toUpperCase() }) : tl("montage.editor.wp2.langs.switchHint")}</p>
    <button type="button" className={speechChanged ? "btn-primary" : "btn-quiet"} disabled={ed.asr.busy || (!ed.file && !ed.sourceLoading)} onClick={onRedo} data-testid="redo-captions">↻ {tl("montage.list.redo")}</button></div>;
  if (!proj.cards.length) {
    return (
      <div className="ed-empty" data-testid="empty-captions">
        {redo}
        <strong>{tl("montage.list.emptyTitle")}</strong><p>{proj.words.length ? tl("montage.list.emptyGrouped") : tl("montage.list.empty")}</p>
        {ed.canWrite && !proj.words.length && gateUp && <p data-testid="captions-gate-pointer">{tl("montage.editor.wp2.gate.pointer")}</p>}
        {ed.canWrite && !proj.words.length && !gateUp && langs}
        {ed.canWrite && !proj.words.length && !gateUp && <div className="ed-empty-actions">
          <button type="button" className="btn-primary" disabled={ed.asr.busy || (!ed.file && !ed.sourceLoading)} onClick={onMake} data-testid="make-captions">{tl("montage.list.make")}</button>
          <button type="button" className="btn-ghost" onClick={onAuto} data-testid="make-automontage">{tl("montage.ed.tab.ai")}</button>
        </div>}
      </div>
    );
  }
  return (
    <div className="ed-list" ref={list} data-testid="caption-list">
      {redo}
      {proj.cards.map((c) => {
        const on = selected === c.id, live = ed.t >= c.start && ed.t < c.end;
        return (
          <Fragment key={`${c.id}:${c.from}:${c.to}`}>
            <button type="button" data-card={c.id} aria-expanded={on} className={`ed-row${on ? " on" : ""}${live ? " live" : ""}${c.hidden ? " off" : ""}`}
              onClick={() => { onSelect(on ? null : c.id); ed.seekSource(c.start + 0.01); }}>
              <time>{clock(c.start)}</time><span>{proj.words.slice(c.from, c.to + 1).map((w) => w.text).join(" ")}{c.hidden ? ` · ${tl("montage.list.hidden")}` : ""}</span>
            </button>
            {on && <div className="ed-insp inline" data-testid="row-insp"><CardInspector ed={ed} cardId={c.id} /></div>}
          </Fragment>
        );
      })}
    </div>
  );
}

/** SA cardInsp: the words of the caption (text on blur, accent star, split after a word), its look, merge, reset position, hide. */
function CardInspector({ ed, cardId }: { ed: Ed; cardId: string }) {
  const { proj } = ed;
  const card = proj.cards.find((c) => c.id === cardId)!;
  const off = !ed.canWrite;
  const patchWord = (i: number, w: Partial<MontageDoc["words"][number]>) => ed.setProj((p) => ({ ...p, words: p.words.map((x, j) => (j === i ? { ...x, ...w } : x)) }));
  return (
    <>
      <div className="ed-words">
        {proj.words.slice(card.from, card.to + 1).map((w, k) => {
          const i = card.from + k;
          return (
            <Fragment key={`${i}:${w.text}`}>
              <span className={`ed-w${w.emphasis ? " em" : ""}`}>
                <input defaultValue={w.text} size={Math.max(2, w.text.length)} disabled={off} aria-label={tl("montage.insp.word", { n: i + 1 })}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (!v || v === w.text) return;
                    patchWord(i, { text: v, raw: w.raw ?? w.text });
                    // SA learnWord: the correction is remembered for the next recognitions of this business (never for Polar: client speech)
                    if (ed.project.business !== "polar") { try { saveGlossary(ed.project.business, recordCorrection(loadGlossary(ed.project.business), w.raw ?? w.text, v)); } catch { /* storage off */ } }
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = w.text; e.currentTarget.blur(); } }} />
                <button type="button" className="ed-w-star" disabled={off} title={tl("montage.insp.emphasize")} aria-label={tl("montage.insp.emphasize")} aria-pressed={!!w.emphasis} onClick={() => patchWord(i, { emphasis: !w.emphasis })}>★</button>
              </span>
              {i < card.to && !off && <button type="button" className="ed-w-cut" title={tl("montage.insp.split")} aria-label={tl("montage.insp.split")} onClick={() => ed.setProj((p) => ({ ...p, cards: splitCard(p.words, p.cards, card.id, i) }))}>✂</button>}
            </Fragment>
          );
        })}
      </div>
      <label className="block"><span className="label">{tl("montage.insp.look")}</span>
        <select className="input" value={card.look ?? ""} disabled={off} data-testid="insp-card-look"
          onChange={(e) => ed.setProj((p) => ({ ...p, cards: p.cards.map((c) => (c.id === card.id ? { ...c, look: e.target.value || undefined } : c)) }))}>
          <option value="">{tl("montage.insp.lookDefault")}</option>
          {Object.values(proj.style.looks).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select></label>
      {!off && (
        <div className="ed-insp-actions">
          <button type="button" className="btn-ghost" onClick={() => ed.setProj((p) => ({ ...p, cards: mergeWithNext(p.cards, card.id) }))}>{tl("montage.insp.merge")}</button>
          {card.offset && <button type="button" className="btn-ghost" onClick={() => ed.setProj((p) => ({ ...p, cards: p.cards.map((c) => (c.id === card.id ? { ...c, offset: undefined } : c)) }))}>{tl("montage.insp.resetPos")}</button>}
          <button type="button" className="btn-quiet del" data-testid="insp-card-hide" onClick={() => ed.setProj((p) => hideCard(p, card.id, !card.hidden))}>{card.hidden ? tl("montage.insp.showCard") : tl("montage.insp.hideCard")}</button>
        </div>
      )}
    </>
  );
}

type Card = { id: string; kind: string; business: string | null; title: string | null; assetId: string | null; thumb: string | null; consent: { organic: string }; lost?: boolean };
/** A material as the picker shows it (also a file just uploaded from this computer, opened straight in the piece picker). */
export type PoolCard = Card;

/** Photos and videos of THIS business (and common ones) that may be used in posts. */
export function InsertPicker({ ed, onClose, onPick, onUpload, initial, uploaded }: {
  ed: Ed; onClose: () => void; onPick: (x: MontageInsert) => void; /** a file from this computer: saved to «Материалы» and put at the playhead (P1-6) */ onUpload?: (f: File) => void;
  /** M2: a video just uploaded from this computer opens straight in the piece picker */ initial?: Card | null; uploaded?: boolean;
}) {
  const [items, setItems] = useState<Card[] | null>(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<"video" | "photo">("video");
  const [chosen, setChosen] = useState<Card | null>(initial ?? null);
  useEffect(() => {
    let live = true;
    setItems(null); setError("");
    fetch(`/api/pool?biz=${ed.project.business}&kind=${kind}&limit=60`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      // a material whose stored file is lost (owner 12.12) is not offered: it could not be cut or exported
      .then((j: { items: Card[] }) => { if (live) setItems(j.items.filter((m) => m.assetId && !m.lost && (!m.business || m.business === ed.project.business) && montageInsertAllowed(m.consent.organic as GateCode | "ok"))); })
      .catch(() => { if (live) setError(tl("montage.ins.error")); });
    return () => { live = false; };
  }, [ed.project.business, kind]);
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }; addEventListener("keydown", esc, true); return () => removeEventListener("keydown", esc, true); }, [onClose]);
  const r = rangeAt(ed.t, ed.proj.duration, INSERT_SEC);
  return (
    <div className="ed-modal" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {chosen ? <BrollFrom ed={ed} card={chosen} onBack={() => setChosen(null)} onPick={onPick} uploaded={uploaded && chosen === initial} /> : (
        <div className="rounded-xl border border-line bg-white p-3 shadow-pop" role="dialog" aria-modal="true" aria-label={tl("montage.ins.title", { biz: ed.project.businessName })} data-testid="insert-picker">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="flex-1 text-sm font-bold">{tl("montage.ins.title", { biz: ed.project.businessName })}</h4>
            {(["video", "photo"] as const).map((k) => <button key={k} type="button" aria-pressed={kind === k} className={kind === k ? "chip bg-ink text-white" : "chip border border-line"} onClick={() => setKind(k)}>{k === "video" ? tl("montage.ins.video") : tl("montage.ins.photo")}</button>)}
            {onUpload && ed.canWrite && <label className="chip cursor-pointer border border-primary text-primary" data-testid="insert-upload">{tl("montage.editor.wp2.drop.fromComputer")}
              <input type="file" accept="video/*,image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onUpload(f); }} /></label>}
            <button type="button" className="btn-quiet !px-1.5" aria-label={tl("montage.ins.close")} onClick={onClose} autoFocus><Icon name="x" className="h-4 w-4" /></button>
          </div>
          <p className="mt-1 text-xs text-muted">{tl("montage.ins.hint", { s: (r.end - r.start).toFixed(1) })} {onUpload && ed.canWrite ? tl("montage.editor.wp2.drop.pickerHint") : ""}</p>
          {error ? <p role="alert" className="mt-2 text-sm text-bad-text">{error}</p> : !items ? <p className="mt-2 text-sm text-muted" role="status">{tl("montage.ins.loading")}</p> : !items.length ? <p className="mt-2 text-sm text-muted">{tl("montage.ins.empty")}</p> : (
            <ul className="mt-2 grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5">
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
      )}
    </div>
  );
}

/**
 * A video from «Материалы» as b-roll: the person finds the moment in the clip (its own player) and the length; the server cuts a short
 * clip with spare picture around it (the 1.5 GB original never goes into the export), and it lands at the playhead as a layer.
 */
function BrollFrom({ ed, card, onBack, onPick, uploaded }: { ed: Ed; card: Card; onBack: () => void; onPick: (x: MontageInsert) => void; uploaded?: boolean }) {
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
    <div className="rounded-xl border border-line bg-white p-3 shadow-pop" role="dialog" aria-modal="true" aria-label={tl("montage.ins.fromTitle")} data-testid="broll-from">
      <div className="flex items-center gap-2">
        <button type="button" className="btn-quiet !px-1.5" onClick={onBack} disabled={busy}>← {tl("montage.ins.back")}</button>
        <h4 className="flex-1 truncate text-sm font-bold">{card.title || tl("montage.ins.video")}</h4>
      </div>
      <p className="mt-1 text-xs text-muted">{tl("montage.ins.fromHint", { at: at.toFixed(1) })}</p>
      {/* the material's own player: the person scrubs to the moment the b-roll starts with */}
      <video ref={ref} src={`/api/pool/${card.assetId}/original`} className="mx-auto mt-2 max-h-[50vh] rounded-lg bg-ink" controls playsInline muted preload="metadata" />
      <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={tl("montage.ins.len")}>
        <span className="text-xs font-semibold">{tl("montage.ins.len")}</span>
        {[2, 3, 4, 5].map((n) => <button key={n} type="button" aria-pressed={len === n} disabled={busy} className={len === n ? "chip bg-ink text-white" : "chip border border-line"} onClick={() => setLen(n)}>{tl("montage.ins.sec", { n })}</button>)}
        <button type="button" className="btn-primary min-h-[40px]" disabled={busy} onClick={() => void add()} data-testid="broll-add">{busy ? tl("montage.ins.preparing") : tl("montage.ins.addHere")}</button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-bad-text">{error}{uploaded ? ` ${tl("montage.editor.wp2.drop.keptInPool")}` : ""}</p>}
    </div>
  );
}
