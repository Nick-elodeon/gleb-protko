/**
 * The montage editor screen as data (port of Social Assist `montage-editor.tsx` + `montage-timeline.tsx`, 07.12 «перенос экрана»):
 * the grid sizes, the timeline fit, keyboard shortcuts and keyboard drag/trim of a timeline item. Pure: the components only draw
 * and route events, so every number here is tested (tests/editor-ui-parity.test.ts) and matches `editor-layout.css`.
 */
import { dragRange, removeItem, setRange, sourceRangeForOutput, type TlItem, type TlRef } from "./timeline";
import type { MontageDoc } from "./doc";

/**
 * Grid of the edit mode (SA `.ed[data-mode=edit]` at ≥901 px: rows 68 / 1fr / 236, columns center + side clamp(380px,34vw,560px)).
 * Panel: the timeline row grows to 32vh (264–320 px, the box is 12 px shorter) because the panel has five lanes (SA three); the
 * center column takes the rest of the width (SA capped it at 820 px and centred the grid: the timeline then did not span the screen).
 */
export const ED_GRID = { topPx: 68, bottomMinPx: 264, bottomVh: 32, bottomMaxPx: 320, bottomGapPx: 12, sideMinPx: 380, sideVw: 34, sideMaxPx: 560, gutterPx: 24, wideFromPx: 901, phoneToPx: 640 } as const;
/** Timeline geometry (SA: lane 44 px, item 32 px, ruler 24 px, names 112 px, handles 8 px; panel lanes 40 px so five fit in the row). */
/** `shortLanePx`: lanes on screens ≤ 874 px tall (1366×768, 1280×800, 1440×850): below 875 px the 40 px lanes need 224 px and the body has less. */
export const TL_GEOMETRY = { rulerPx: 24, lanePx: 40, shortLanePx: 36, shortFromVh: 874, itemPx: 30, namesPx: 112, handlePx: 8, headPx: 42, phoneLanePx: 56, phoneItemPx: 44, phoneNamesPx: 84, phoneHandlePx: 20 } as const;
/** Auto-fit keeps a clip readable: ≥30 px per second (SA 24; 30 makes a 2 s b-roll ≥60 px), ≤160; «Весь ролик» squeezes to ≥8. */
export const TL_FIT_FLOOR = 30;
export const TL_FIT_MAX = 160;
export const TL_ZOOM_MIN = 8;
export const TL_ZOOM_MAX = 240;

/** Pixels per second that show the whole clip in the scroller (SA `fit`: 24 px of air at the end). */
export function fitPps(scrollerWidth: number, outputDuration: number, floor = TL_FIT_FLOOR): number {
  if (!(outputDuration > 0) || !(scrollerWidth > 0)) return floor;
  return Math.max(floor, Math.min(TL_FIT_MAX, (scrollerWidth - 24) / outputDuration));
}

/** Ruler step, seconds (SA: 1 / 2 / 5; panel adds 10 for long clips squeezed by «Весь ролик»). */
export const tickStep = (pps: number) => (pps > 90 ? 1 : pps > 45 ? 2 : pps > 20 ? 5 : 10);

/** Where the regions land at a viewport size (mirrors the CSS grid; used by the acceptance numbers). */
/** Lane height at a viewport height (short screens get 36 px lanes). */
export const laneHeight = (vh: number) => (vh <= TL_GEOMETRY.shortFromVh ? TL_GEOMETRY.shortLanePx : TL_GEOMETRY.lanePx);

/** SA removedPunches: punch zooms the person removed stay removed when a revision rebuilds the zooms. */
export function dropRemovedPunches<Z extends { start: number; snap?: boolean }>(zooms: Z[], removed: ReadonlyArray<{ start: number }>): Z[] {
  return removed.length ? zooms.filter((z) => !(z.snap === true && removed.some((g) => Math.abs(g.start - z.start) < 0.5))) : zooms;
}

export function editorGeometry(vw: number, vh: number) {
  const g = ED_GRID;
  if (vw < g.wideFromPx) {
    // narrow: one column (preview, timeline, panel), the editor scrolls inside itself
    const bottom = vw <= g.phoneToPx ? 320 : 230;
    return { layout: vw <= g.phoneToPx ? "phone" as const : "narrow" as const, top: null, center: { w: vw }, side: { w: vw }, bottom: { h: bottom, w: vw - 0 } };
  }
  const side = Math.min(g.sideMaxPx, Math.max(g.sideMinPx, (vw * g.sideVw) / 100));
  const bottom = Math.min(g.bottomMaxPx, Math.max(g.bottomMinPx, (vh * g.bottomVh) / 100));
  const center = vw - side;
  return { layout: "wide" as const, top: { h: g.topPx }, center: { w: center, h: vh - g.topPx - bottom }, side: { w: side }, bottom: { h: bottom - g.bottomGapPx, w: vw - 2 * g.gutterPx } };
}

export type EdKey = { key: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };
export type EdAction =
  | { type: "toggle" } | { type: "pause" } | { type: "play"; faster: boolean } | { type: "back"; sec: number }
  | { type: "step"; sec: number } | { type: "home" } | { type: "end" }
  | { type: "undo" } | { type: "redo" } | { type: "remove" } | { type: "deselect" } | null;

/**
 * Editor-wide shortcuts (SA: Space, ⌘/Ctrl+Z, ⌘/Ctrl+Shift+Z, Delete/Backspace, ←/→ a frame, Shift a second; panel adds J/K/L,
 * Home/End, Ctrl+Y and Esc). `target`: where the key was pressed — "field" (input, textarea, select, contenteditable) never acts;
 * "control" (button, link, tab, slider, timeline item…) keeps non-modifier keys for itself, as in SA.
 */
export function editorKey(e: EdKey, target: "field" | "control" | "page"): EdAction {
  if (target === "field") return null;
  const mod = !!(e.metaKey || e.ctrlKey);
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === "z") return e.shiftKey ? { type: "redo" } : { type: "undo" };
    if (k === "y") return { type: "redo" };
    return null;
  }
  if (target === "control") return e.key === "Escape" ? { type: "deselect" } : null;
  switch (e.key) {
    case " ": return { type: "toggle" };
    case "k": case "K": return { type: "pause" };
    case "l": case "L": return { type: "play", faster: false };
    case "j": case "J": return { type: "back", sec: 1 };
    case "ArrowLeft": return { type: "step", sec: e.shiftKey ? -1 : -1 / 30 };
    case "ArrowRight": return { type: "step", sec: e.shiftKey ? 1 : 1 / 30 };
    case "Home": return { type: "home" };
    case "End": return { type: "end" };
    case "Delete": case "Backspace": return { type: "remove" };
    case "Escape": return { type: "deselect" };
    default: return null;
  }
}

/** Which kind of element a key event came from (DOM-free: the component passes `closest` answers). */
export function keyTarget(el: { closest: (sel: string) => unknown } | null): "field" | "control" | "page" {
  if (!el) return "page";
  if (el.closest("input,textarea,select,[contenteditable],[contenteditable=true]")) return "field";
  // a timeline block takes focus on a click: the editor keys (Space, Delete, J/K/L, frame step…) still work on it; its own ←/→ move it
  if (el.closest("[data-tl-key]") && !el.closest("button")) return "page"; // a real button inside a block (× on a punch zoom) keeps its keys
  if (el.closest("button,a[href],summary,[role=button],[role=tab],[role=radio],[role=slider],[role=menuitem],[role=option],dialog,[role=dialog],video")) return "control";
  return "page";
}

/**
 * Keyboard drag/trim of a focused timeline item: ←/→ move by 0.1 s (Shift: 1 s); Alt+←/→ move the right edge (length);
 * Alt+Shift+←/→ move the left edge. Null when the key is not one of these or the item is locked (split by a cut).
 */
export function itemKeyMove(e: EdKey): { mode: "move" | "l" | "r"; dt: number } | null {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return null;
  if (e.metaKey || e.ctrlKey) return null;
  const sign = e.key === "ArrowRight" ? 1 : -1;
  if (e.altKey) return { mode: e.shiftKey ? "l" : "r", dt: sign * 0.1 };
  return { mode: "move", dt: sign * (e.shiftKey ? 1 : 0.1) };
}

/** Applies a keyboard move/trim to the document (same maths as a mouse drag, no snapping). Null = nothing changes. */
export function nudgeItem<T extends MontageDoc>(doc: T, item: TlItem, mode: "move" | "l" | "r", dt: number): T | null {
  if (item.locked) return null;
  const r = dragRange({ mode, start: item.start, end: item.end, min: item.segment.outputStart, max: item.segment.outputEnd }, dt, [], 0);
  if (Math.abs(r.start - item.start) < 1e-6 && Math.abs(r.end - item.end) < 1e-6) return null;
  const src = sourceRangeForOutput(item, r.start, r.end);
  return setRange(doc as never, item.ref, src.start, src.end) as T;
}

/** SA: Delete on a caption hides that caption card (it stays in the transcript); «Показать» brings it back. */
export function hideCard<T extends Pick<MontageDoc, "cards">>(doc: T, id: string, hidden = true): T {
  return { ...doc, cards: doc.cards.map((c) => (c.id === id ? { ...c, hidden: hidden || undefined } : c)) };
}

/** Side tab that holds the inspector of a timeline selection (SA: card → «Титры», overlay/anim → «Графика»). */
export type EdTab = "text" | "ai" | "captions" | "plaques" | "audio" | "versions" | "publish";
export function tabForSelection(r: TlRef | null): EdTab | null {
  if (!r) return null;
  if (r.kind === "anim" || r.kind === "overlay") return "plaques";
  if (r.kind === "card") return "captions"; // SA: a caption opens «Титры» with its row expanded
  return null; // insert, zoom, quiet, dip: the selection pane over the side panel (SA `timelineOnly` pane)
}

/** SA auto-run dialog steps: speech → genre → montage → render (SA `AutoStep` order prepare…done). */
export type AutoStepId = "speech" | "genre" | "montage" | "render";
export type AutoStepState = "wait" | "now" | "done" | "failed";
export type AutoPhase = "wait" | "running" | "done" | "failed";
export function autoRunSteps(i: { words: number; asrBusy: boolean; waitWords: boolean; montage: AutoPhase; render: AutoPhase }): { steps: Array<{ id: AutoStepId; state: AutoStepState }>; overall: "running" | "done" | "failed" } {
  const montageStarted = i.montage !== "wait";
  const speech: AutoStepState = i.asrBusy || i.waitWords ? "now" : i.words > 0 || montageStarted ? "done" : i.montage === "failed" ? "failed" : "now";
  const genre: AutoStepState = montageStarted ? "done" : speech === "done" ? "now" : "wait";
  const montage: AutoStepState = i.montage === "running" ? "now" : i.montage === "done" ? "done" : i.montage === "failed" ? "failed" : "wait";
  const render: AutoStepState = i.render === "running" ? "now" : i.render === "done" ? "done" : i.render === "failed" ? "failed" : i.montage === "done" ? "now" : "wait";
  const failed = i.montage === "failed" || i.render === "failed";
  return { steps: [{ id: "speech", state: speech }, { id: "genre", state: genre }, { id: "montage", state: montage }, { id: "render", state: render }], overall: failed ? "failed" : i.render === "done" ? "done" : "running" };
}

/**
 * Removes a timeline item as one step: a caption card is hidden (SA), anything else removed; a removed punch zoom is remembered in
 * the document (`removedPunches`, SA) so a later AI revision does not bring it back — the same step, so undo forgets it too.
 */
export function removeTimelineItem<T extends MontageDoc>(doc: T, ref: TlRef): T {
  if (ref.kind === "card") return hideCard(doc, ref.key);
  const next = removeItem(doc as never, ref) as T;
  const z = ref.kind === "zoom" ? doc.zooms[Number(ref.key)] : undefined;
  return z?.snap === true ? { ...next, removedPunches: [...(doc.removedPunches ?? []), { start: z.start, end: z.end }].slice(-100) } : next;
}

/**
 * The automatic montage's plan (or a revision) applied to the editor's document. Everything the plan does not own stays — above all the
 * server build's b-roll inserts (owner 10.12: the reel must keep the b-roll of the other videos; the cuts' effect on them is fitted later by
 * `fitInsertsToCuts`). A «не резать» document (`keepWhole`) keeps its timeline: no cut of the plan reaches it. Pure.
 */
export function docWithPlan(d: MontageDoc, plan: import("@/lib/montage/claude/plan").ClaudeMontagePlan, deps: {
  toProject: (d: MontageDoc) => import("@/lib/montage/types").MontageProject;
  projectFromClaude: (p: import("@/lib/montage/types").MontageProject, plan: import("@/lib/montage/claude/plan").ClaudeMontagePlan) => import("@/lib/montage/types").MontageProject;
  keepFonts: (before: MontageDoc["anims"], next: MontageDoc["anims"]) => MontageDoc["anims"];
}): MontageDoc {
  const p = deps.projectFromClaude(deps.toProject(d), d.keepWhole ? { ...plan, cuts: [] } : plan);
  // SA MG8: a punch zoom the person removed does not come back with a revision
  p.zooms = dropRemovedPunches(p.zooms, d.removedPunches ?? []);
  // a revision rebuilds the plaques: the font the owner picked for one stays with it (a move is already in the plan's own position)
  return { ...d, cuts: d.keepWhole ? d.cuts : p.cuts, words: p.words, style: p.style, overlays: p.overlays, zooms: p.zooms, anims: deps.keepFonts(d.anims, p.anims as MontageDoc["anims"]), captionOff: p.captionOff, claude: plan } as MontageDoc;
}

/**
 * «Можно показать ИИ кадры из видео» (owner 10.12: the montage AI may see frames with people, Polar and HomeStory alike): ON by default,
 * for both brands, remembered OFF only when the person unticks it in this browser (re-ticking forgets the «off»). The key is new again
 * (v3, 10.12 evening: a new Polar project showed the box unticked — an «off» stored under v2 by an earlier untick, any brand, any test
 * run, or the strict v1 rule of a stale page; none of them carries over now).
 */
export const FRAMES_ALLOWED_KEY = "gp.claudeMontage.framesAllowed.v3";
/** Keys of the earlier rules: removed on the first read, never read. */
export const FRAMES_ALLOWED_OLD_KEYS = ["gp.claudeMontage.framesAllowed", "gp.claudeMontage.framesAllowed.v2"] as const;
export const framesAllowedFrom = (stored: string | null | undefined): boolean => stored !== "0";
