"use client";
import { errorMessage } from "@/lib/api-client";
/**
 * Timeline tools and the selection inspector (07.12 screen parity with Social Assist):
 *  — `TimelineToolbar`: the add buttons in the timeline header (SA `tools`: graphics, zoom, no captions; panel adds own material,
 *    a cut between two marks, music quieter here). Everything is put at the playhead and is one undo step.
 *  — `SelectionInspector`: what is picked on the timeline, in the side column (SA `timelineOnly` pane and the caption row
 *    inspector): a caption card (words, accent, split, merge, look, hide), b-roll (sound, fade, which part of the clip), a zoom
 *    (strength), a caption pause, a music dip (level). «Назад к списку» returns to the tab.
 *  — `InsertPicker`: photos and videos of THIS business from «Материалы» (modal over the editor).
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { DEFAULT_MUSIC, type MontageDoc, type MontageInsert } from "@/lib/video-editor/doc";
import { cutRange, rangeAt, type TlRef } from "@/lib/video-editor/timeline";
import { hideCard, removeTimelineItem } from "@/lib/video-editor/editor-ui";
import { montageInsertAllowed, type GateCode } from "@/lib/pool/gate-text";
import { mergeWithNext, splitCard } from "@/lib/montage/grouping";
import { cardEditText, editCardText, wordIndexAt } from "@/lib/video-editor/word-edit";
import { cutFrames, parseVideoKey, splitVideoAt } from "@/lib/video-editor/video-row";
import { loadGlossary, recordCorrection, saveGlossary } from "@/lib/montage/glossary";
import { isPunchZoom, MAX_ZOOM, PUNCH_MAX, PUNCH_MIN } from "@/lib/montage/zoom";
import { t as tl } from "@/i18n";
import { MediaPreview, MediaThumb, type PreviewItem } from "@/components/content/media-preview";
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
      <button type="button" className="btn-ghost" data-testid="tl-split" title={tl("montage.vrow.splitTip")} onClick={() => {
        const next = splitVideoAt(proj, ed.t);
        if (!next) { ed.say(tl("montage.vrow.splitNothing"), "info"); return; }
        ed.setProj((p) => splitVideoAt(p, ed.t) ?? p);
        ed.say(tl("montage.vrow.splitDone"), "ok");
      }}>{tl("montage.vrow.split")}</button>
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
  if (selected.kind === "video") {
    const r = parseVideoKey(selected.key);
    if (!r) return null;
    const can = !off && !!cutFrames(proj, r.start, r.end);
    return (
      <div className="ed-insp" data-testid="insp-video">
        {head(tl("montage.vrow.selected"), r)}
        <p className="text-xs text-muted">{tl("montage.vrow.inspHint")}</p>
        {!off && <div className="ed-insp-actions">
          <button type="button" className="btn-ghost" onClick={() => ed.playRange(Math.max(0, r.start - 0.5), Math.min(proj.duration, r.end + 0.5))}>{tl("montage.vrow.listen")}</button>
          <button type="button" className="btn-danger" disabled={!can} data-testid="video-cut" title={can ? undefined : tl("montage.vrow.cantCut")}
            onClick={() => { ed.setProj((p) => { const cuts = cutFrames(p, r.start, r.end); return cuts ? { ...p, cuts } : p; }); onClose(); ed.say(tl("montage.tl.cutDone"), "ok"); }}>✂ {tl("montage.vrow.cut")}</button>
        </div>}
      </div>
    );
  }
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
 * SA «Титры» list (`leftTab === 'cards'`): a row per caption card — time + the text AS A FIELD in place (owner 20.12: «тыкнул на текст —
 * и он сразу меняется на месте, без блока и окна»), the live one marked, a hidden one dimmed; the card's other actions (accent, split,
 * merge, look, hide) are small icons in the row, shown on hover / focus / for the picked row. «Сделать титры заново», and the empty state
 * with «Сделать титры» / «Автомонтаж». «Язык видео» / «Язык титров» sit right above «Сделать титры» and «Сделать титры заново» (owner 08.12).
 */
export function CaptionList({ ed, selected, onSelect, onRedo, onMake, onAuto, editSignal = 0 }: { ed: Ed; selected: string | null; onSelect: (id: string | null) => void; onRedo: () => void; onMake: () => void; onAuto: () => void;
  /** grows on a double click of a caption block on the timeline: the text field of the picked card takes the focus */ editSignal?: number }) {
  const { proj } = ed;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const list = useRef<HTMLDivElement>(null);
  const fieldOf = (id: string) => list.current?.querySelector<HTMLTextAreaElement>(`[data-card="${CSS.escape(id)}"] textarea`) ?? null;
  useEffect(() => {
    if (!editSignal || !selectedRef.current) return;
    const el = fieldOf(selectedRef.current);
    if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); }
  }, [editSignal]);
  useEffect(() => { if (selected) list.current?.querySelector(`[data-card="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" }); }, [selected]);
  // Enter / ↓ at the end / ↑ at the start walk through the rows (the next field takes the focus, the player goes there)
  const step = (id: string, dir: 1 | -1) => {
    const i = proj.cards.findIndex((c) => c.id === id), to = proj.cards[i + dir];
    const next = to && fieldOf(to.id);
    if (next) { next.focus({ preventScroll: false }); const at = dir > 0 ? 0 : next.value.length; next.setSelectionRange(at, at); }
  };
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
      {proj.cards.map((c) => (
        <CaptionRow key={c.id} ed={ed} card={c} on={selected === c.id} live={ed.t >= c.start && ed.t < c.end} onSelect={onSelect} step={step} />
      ))}
    </div>
  );
}

const ROW_ICON_CLS = "h-4 w-4";
/** The text in the row is the field: the click puts the caret into the clicked word, the player stands on this card (no autoplay). */
function CaptionRow({ ed, card: c, on, live, onSelect, step }: { ed: Ed; card: MontageDoc["cards"][number]; on: boolean; live: boolean; onSelect: (id: string | null) => void; step: (id: string, dir: 1 | -1) => void }) {
  const { proj } = ed;
  const off = !ed.canWrite;
  const value = cardEditText(proj.words, c);
  const [v, setV] = useState(value);
  const [caret, setCaret] = useState<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef(false);
  useEffect(() => { setV(value); setCaret(null); }, [value]);
  // the height follows the text (a wrapped card shows all its lines)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  const dirty = v !== value;
  const n = c.to - c.from + 1;
  const at = caret == null ? null : Math.min(n - 1, wordIndexAt(value, caret));
  const arrive = () => { if (!on) onSelect(c.id); ed.seekSource(c.start + 0.01); };
  const save = (text: string) => {
    const r = editCardText(ed.proj, c.id, text);
    if (r.reason === "too_many") { ed.say(tl("montage.edtext.tooMany"), "bad"); return; }
    if (!r.changed) return;
    ed.setProj((p) => editCardText(p, c.id, text).doc);
    learn(ed, r.corrections);
    if (r.hidden) ed.say(tl("montage.edtext.emptyHidden"), "info");
  };
  const patchWord = (i: number) => ed.setProj((p) => ({ ...p, words: p.words.map((x, j) => (j === i ? { ...x, emphasis: !x.emphasis, emphasisSet: true } : x)) }));
  const label = tl("montage.edtext.cardLabel");
  const act = "ed-row-act";
  return (
    <div data-card={c.id} data-testid="caption-row" className={`ed-row${on ? " on" : ""}${live ? " live" : ""}${c.hidden ? " off" : ""}`}>
      <div className="ed-row-time">
        <button type="button" tabIndex={-1} data-testid="row-time" aria-label={tl("montage.row.seek", { time: clock(c.start) })} title={tl("montage.row.seek", { time: clock(c.start) })}
          onClick={() => { onSelect(c.id); ed.seekSource(c.start + 0.01); }}>{clock(c.start)}</button>
        {c.hidden && <em>{tl("montage.list.hidden")}</em>}
      </div>
      <textarea ref={ref} className="ed-row-text" rows={1} value={v} readOnly={off} aria-label={`${clock(c.start)} · ${label}`} title={off ? undefined : tl("montage.edtext.cardHint")} data-testid="card-text" spellCheck
        onChange={(e) => setV(e.target.value)}
        onFocus={arrive}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          const el = e.currentTarget;
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); el.blur(); step(c.id, 1); }
          else if (e.key === "Enter") { if (off) e.preventDefault(); }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel.current = true; setV(value); el.blur(); }
          else if (e.key === "ArrowDown" && el.selectionStart === el.value.length && el.selectionEnd === el.value.length) { e.preventDefault(); el.blur(); step(c.id, 1); }
          else if (e.key === "ArrowUp" && el.selectionStart === 0 && el.selectionEnd === 0) { e.preventDefault(); el.blur(); step(c.id, -1); }
        }}
        onBlur={() => {
          if (cancel.current) { cancel.current = false; return; }
          if (!off && v !== value) save(v);
        }} />
      {!off && (
        <div className="ed-row-acts" role="group" aria-label={tl("montage.insp.card")}>
          <button type="button" className={act} data-testid="row-accent" disabled={at == null || dirty} aria-pressed={at != null && !!proj.words[c.from + at]?.emphasis}
            title={tl("montage.insp.emphasize")} aria-label={tl("montage.insp.emphasize")} onClick={() => at != null && patchWord(c.from + at)}><Icon name="spark" className={ROW_ICON_CLS} /></button>
          <button type="button" className={act} data-testid="row-split" disabled={at == null || dirty || at >= n - 1}
            title={tl("montage.insp.split")} aria-label={tl("montage.insp.split")} onClick={() => at != null && ed.setProj((p) => ({ ...p, cards: splitCard(p.words, p.cards, c.id, c.from + at) }))}><Icon name="scissors" className={ROW_ICON_CLS} /></button>
          <button type="button" className={act} data-testid="row-merge" disabled={proj.cards[proj.cards.length - 1]?.id === c.id}
            title={tl("montage.insp.merge")} aria-label={tl("montage.insp.merge")} onClick={() => ed.setProj((p) => ({ ...p, cards: mergeWithNext(p.cards, c.id) }))}><Icon name="merge" className={ROW_ICON_CLS} /></button>
          {c.offset && <button type="button" className={act} data-testid="row-reset"
            title={tl("montage.insp.resetPos")} aria-label={tl("montage.insp.resetPos")} onClick={() => ed.setProj((p) => ({ ...p, cards: p.cards.map((x) => (x.id === c.id ? { ...x, offset: undefined } : x)) }))}><Icon name="back" className={ROW_ICON_CLS} /></button>}
          <select className="ed-row-look" value={c.look ?? ""} data-testid="row-look" title={tl("montage.insp.look")} aria-label={tl("montage.insp.look")}
            onChange={(e) => ed.setProj((p) => ({ ...p, cards: p.cards.map((x) => (x.id === c.id ? { ...x, look: e.target.value || undefined } : x)) }))}>
            <option value="">{tl("montage.insp.lookDefault")}</option>
            {Object.values(proj.style.looks).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <button type="button" className={act} data-testid="row-hide" aria-pressed={!!c.hidden}
            title={c.hidden ? tl("montage.insp.showCard") : tl("montage.insp.hideCard")} aria-label={c.hidden ? tl("montage.insp.showCard") : tl("montage.insp.hideCard")}
            onClick={() => ed.setProj((p) => hideCard(p, c.id, !c.hidden))}><Icon name={c.hidden ? "eye" : "eyeoff"} className={ROW_ICON_CLS} /></button>
        </div>
      )}
    </div>
  );
}

/**
 * The caption card: its whole text in one field (owner 13.12: click and rewrite all of it — words, punctuation, a new line for a line
 * break; Enter or leaving the field saves, Esc cancels; the times of unchanged words stay, new words share the card's time), then the
 * look, merge, reset position and hide. The word chips (accent star, split after a word) stay behind «По словам».
 */
function CardInspector({ ed, cardId, autoFocus, onFocused }: { ed: Ed; cardId: string; autoFocus?: boolean; onFocused?: () => void }) {
  const { proj } = ed;
  const card = proj.cards.find((c) => c.id === cardId)!;
  const off = !ed.canWrite;
  const [byWord, setByWord] = useState(false);
  const patchWord = (i: number, w: Partial<MontageDoc["words"][number]>) => ed.setProj((p) => ({ ...p, words: p.words.map((x, j) => (j === i ? { ...x, ...w } : x)) }));
  return (
    <>
      <CardText ed={ed} cardId={cardId} autoFocus={autoFocus} onFocused={onFocused} />
      <button type="button" className="btn-quiet ed-byword" aria-expanded={byWord} onClick={() => setByWord((v) => !v)} data-testid="card-byword">{byWord ? "▾" : "▸"} {tl("montage.edtext.byWord")}</button>
      {byWord && <div className="ed-words" data-testid="card-words">
        {proj.words.slice(card.from, card.to + 1).map((w, k) => {
          const i = card.from + k;
          return (
            <Fragment key={`${i}:${w.text}`}>
              <span className={`ed-w${w.emphasis ? " em" : ""}`}>
                <span className="ed-w-text" title={w.raw && w.raw !== w.text ? w.raw : undefined}>{w.text}</span>
                <button type="button" className="ed-w-star" disabled={off} title={tl("montage.insp.emphasize")} aria-label={`${tl("montage.insp.emphasize")}: ${w.text}`} aria-pressed={!!w.emphasis} onClick={() => patchWord(i, { emphasis: !w.emphasis, emphasisSet: true })}>★</button>
              </span>
              {i < card.to && !off && <button type="button" className="ed-w-cut" title={tl("montage.insp.split")} aria-label={tl("montage.insp.split")} onClick={() => ed.setProj((p) => ({ ...p, cards: splitCard(p.words, p.cards, card.id, i) }))}>✂</button>}
            </Fragment>
          );
        })}
      </div>}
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

/** Remembers single-word corrections for the next recognitions of this business (never for Polar: client speech). */
function learn(ed: Ed, corrections: ReadonlyArray<{ from: string; to: string }>) {
  if (ed.project.business === "polar" || !corrections.length) return;
  try {
    let g = loadGlossary(ed.project.business);
    for (const c of corrections) g = recordCorrection(g, c.from, c.to);
    saveGlossary(ed.project.business, g);
  } catch { /* storage off */ }
}

/**
 * Free text of words: one field, Enter (or leaving it) saves, Shift+Enter is a new line (a line break in the caption), Esc cancels.
 * Used for a caption card and, in «Текст», for a marked stretch of the transcript. One save is one undo step.
 */
export function WordsTextField({ value, onSave, disabled, autoFocus, onFocused, label, testId }: {
  value: string; onSave: (text: string) => void; disabled?: boolean; autoFocus?: boolean; onFocused?: () => void; label: string; testId: string;
}) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef(false);
  useEffect(() => { setV(value); }, [value]);
  useEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); }
    onFocused?.();
  }, [autoFocus, onFocused]);
  const lines = Math.min(6, Math.max(2, v.split("\n").length + Math.floor(v.length / 42)));
  return (
    <textarea ref={ref} className="input ed-text-field" value={v} rows={lines} readOnly={disabled} aria-label={label} data-testid={testId} spellCheck
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel.current = true; setV(value); e.currentTarget.blur(); }
      }}
      onBlur={() => {
        if (cancel.current) { cancel.current = false; return; }
        if (!disabled && v !== value) onSave(v);
      }} />
  );
}

function CardText({ ed, cardId, autoFocus, onFocused }: { ed: Ed; cardId: string; autoFocus?: boolean; onFocused?: () => void }) {
  const card = ed.proj.cards.find((c) => c.id === cardId);
  if (!card) return null;
  const value = cardEditText(ed.proj.words, card);
  return (
    <div className="ed-card-text">
      <WordsTextField value={value} disabled={!ed.canWrite} autoFocus={autoFocus} onFocused={onFocused} label={tl("montage.edtext.cardLabel")} testId="card-text"
        onSave={(text) => {
          const r = editCardText(ed.proj, cardId, text);
          if (r.reason === "too_many") { ed.say(tl("montage.edtext.tooMany"), "bad"); return; }
          if (!r.changed) return;
          ed.setProj((p) => editCardText(p, cardId, text).doc);
          learn(ed, r.corrections);
          if (r.hidden) ed.say(tl("montage.edtext.emptyHidden"), "info");
        }} />
      <p className="text-xs text-muted">{tl("montage.edtext.cardHint")}</p>
    </div>
  );
}

type Card = { id: string; kind: string; business: string | null; title: string | null; assetId: string | null; thumb: string | null; consent: { organic: string }; lost?: boolean; durationSec?: number | null; createdAt?: string; capturedAt?: string | null };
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
  /** owner 15.12: a photo opens large first (← → through the photos); «Вставить с этого места» there, or «+» on the tile at once */
  const [photoAt, setPhotoAt] = useState<number | null>(null);
  const previewOpen = useRef(false);
  previewOpen.current = photoAt != null;
  useEffect(() => {
    let live = true;
    setItems(null); setError("");
    fetch(`/api/pool?biz=${ed.project.business}&kind=${kind}&limit=60`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      // a material whose stored file is lost (owner 12.12) is not offered: it could not be cut or exported
      .then((j: { items: Card[] }) => { if (live) setItems(j.items.filter((m) => m.assetId && !m.lost && (!m.business || m.business === ed.project.business) && montageInsertAllowed(m.consent.organic as GateCode | "ok"))); })
      .catch(() => { if (live) setError(tl("montage.ins.error")); });
    return () => { live = false; };
  }, [ed.project.business, kind]);
  // Esc closes the picker, but only the photo preview while it is open (the preview closes itself)
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !previewOpen.current) { e.stopPropagation(); onClose(); } }; addEventListener("keydown", esc, true); return () => removeEventListener("keydown", esc, true); }, [onClose]);
  const r = rangeAt(ed.t, ed.proj.duration, INSERT_SEC);
  const insertPhoto = (m: Card) => onPick({ id: newId("ins"), assetId: m.assetId!, kind: "photo", name: (m.title || tl("montage.ins.photo")).slice(0, 200), start: r.start, end: r.end, fade: true });
  const photos = kind === "photo" ? items ?? [] : [];
  const photoItems: PreviewItem[] = photos.map((m) => ({ key: m.id, kind: "photo", name: m.title || tl("montage.ins.photo"), poster: m.thumb, src: `/api/pool/${m.id}/preview`, createdAt: m.capturedAt ?? m.createdAt ?? null }));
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
              {items.map((m, i) => (
                <li key={m.id} className="relative">
                  {/* a video opens its own player (the moment to take); a photo opens large — neither adds anything by itself */}
                  <button type="button" className="block w-full overflow-hidden rounded-lg border border-line text-left hover:border-primary focus-visible:border-primary"
                    aria-label={tl("montage.preview.open", { name: m.title || (m.kind === "photo" ? tl("montage.ins.photo") : tl("montage.ins.video")) })} data-testid="insert-open"
                    onClick={() => (m.kind === "photo" ? setPhotoAt(i) : setChosen(m))}>
                    <MediaThumb poster={m.thumb} video={m.kind === "video" ? `/api/pool/${m.id}/original` : null} durationSec={m.durationSec} className="aspect-[9/16] w-full" />
                    <span className="block truncate px-1.5 py-1 text-micro">{m.title || "—"}</span>
                  </button>
                  {m.kind === "photo" && ed.canWrite && (
                    <button type="button" className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-full border-2 border-white bg-ink/40 text-white shadow hover:bg-primary"
                      onClick={() => insertPhoto(m)} aria-label={`${tl("montage.ins.addHere")}: ${m.title || tl("montage.ins.photo")}`} title={tl("montage.ins.addHere")} data-testid="insert-photo-add">
                      <Icon name="plus" className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <MediaPreview items={photoItems} at={photoAt} onAt={setPhotoAt} picked={() => false} pickLabel={tl("montage.ins.addHere")}
            blocked={() => (ed.canWrite ? null : tl("montage.preview.readOnly"))}
            onToggle={(it) => { const m = photos.find((x) => x.id === it.key); if (m && ed.canWrite) { setPhotoAt(null); insertPhoto(m); } }} />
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
    } catch (e) { setError(errorMessage(e, tl("montage.ins.clipFailed"))); } finally { setBusy(false); }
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
