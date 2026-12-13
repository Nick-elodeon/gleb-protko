/** Montage engine data model. Pure data: the same project drives preview, editing and export. */
import type { FrameSettings } from './frame';
import type { CutRange } from './time-map';

/** `raw` is what speech recognition heard; `text` is what is shown. They differ once a word is corrected. */
export type Word = { id: number; text: string; start: number; end: number; emphasis?: boolean; raw?: string;
  /** The person set the emphasis by hand (the rules for numbers and brand terms no longer change it). */
  emphasisSet?: boolean;
  /** A forced line break after this word inside its caption card (typed as a new line in the card text). */
  br?: boolean };

export type GroupMode =
  | { kind: 'word' }
  | { kind: 'count'; n: number }
  | { kind: 'pause'; gap: number; maxWords: number }
  | { kind: 'phrase'; maxWords: number; maxChars: number }
  | { kind: 'sentence'; maxChars: number };

/** One card = the words shown together. `from`/`to` are inclusive indices into `words`. */
export type Card = {
  id: string;
  from: number;
  to: number;
  start: number;
  end: number;
  /** Key into style.looks; falls back to style.defaultLook. */
  look?: string;
  /** Normalised offset from the look's default position (fractions of width/height). */
  offset?: { x: number; y: number };
  hidden?: boolean;
};

/** 'single' shows only the word being spoken now (one word on screen at a time). */
export type WordMode = 'static' | 'karaoke' | 'reveal-pop' | 'reveal-fade' | 'reveal-slide' | 'single';

export type CaptionLook = {
  id: string;
  name: string;
  /** Font size as % of frame width. */
  sizePct: number;
  weight: number;
  upper: boolean;
  lineHeight: number;
  color: string;
  /** Colour for the active word (karaoke) and emphasised words. */
  accent: string;
  strokeColor?: string;
  strokePct?: number;
  shadow?: boolean;
  chip?: { color: string; padPct: number; radiusPct: number };
  align: 'center' | 'left';
  /** Vertical centre of the block, 0..1 of frame height. */
  y: number;
  /** Horizontal anchor, 0..1 of frame width (centre for align=center). */
  x: number;
  maxWidthPct: number;
  maxLines: number;
  wordMode: WordMode;
  enter: 'none' | 'fade' | 'pop' | 'slide-up';
  exit: 'none' | 'fade';
};

export type OverlayKind = 'hook' | 'price' | 'stat' | 'endcard' | 'scene' | 'iconlabel' | 'list';

export type Overlay = {
  id: string;
  kind: OverlayKind;
  start: number;
  end: number;
  /** Normalised centre (hook: left edge anchor). */
  x: number;
  y: number;
  /** Main text. For hook, `\n` separates the big first line from the rest; for list, one item per line. */
  text: string;
  /** Small uppercase label above the main text (e.g. "EUROLED.LV · FITO LAMPA"). */
  tag?: string;
  sub?: string;
  /** Lucide icon name (see ICON_NAMES). */
  icon?: string;
  /** Accent-filled chip text (price: under the value; scene: footer). */
  chip?: string;
  /** Scene diagram. */
  diagram?: 'grow' | 'none';
  accent?: string;
  scale?: number;
  source?: { rule: string; wordFrom?: number; wordTo?: number };
};

export type Palette = { accent: string; dark: string; light: string; text: string };

export type EntityKind = 'hook' | 'price' | 'stat' | 'domain' | 'address';

export type Rule = { entity: EntityKind | 'address+domain'; overlay: OverlayKind | 'none'; hold?: number };

export type MontageStyle = {
  id: string;
  name: string;
  fontFamily: string;
  /** Claude montage (owner rule): captions without punctuation marks (the transcript keeps them). */
  noPunctuation?: boolean;
  palette: Palette;
  looks: Record<string, CaptionLook>;
  defaultLook: string;
  /** Look used for cards that overlap the hook overlay (optional). */
  hookLook?: string;
  group: GroupMode;
  rules: Rule[];
  /** Minimum gap between non-hook overlays, seconds. */
  minGap: number;
  /** Cap on overlays per minute of video. */
  maxPerMinute: number;
  /** Emphasise numeric words and these terms (case-insensitive) in captions. */
  emphasis: { numbers: boolean; terms: string[] };
};

export type MontageProject = {
  duration: number;
  /** Language explicitly selected for local speech recognition; absent means language-sensitive rules must not guess. */
  speechLanguage?: 'lv' | 'ru' | 'en';
  /** Source-time intervals removed from both video and audio; the original file is unchanged. */
  cuts?: CutRange[];
  /** Recognized words omitted from captions only; transcript and original audio/video stay intact. */
  captionOmittedWordIds?: number[];
  words: Word[];
  cards: Card[];
  overlays: Overlay[];
  /** Zooms on the footage: gentle pushes (scale <= 1.05 by house rule) and, from plan V3, punch zooms (see Zoom). */
  zooms: Zoom[];
  /** Time ranges where caption cards are suppressed (e.g. a baked-in end card). */
  captionOff: Array<{ start: number; end: number }>;
  /** Claude montage animations (source time): timing and hand edits; the code is in the plan. */
  anims?: MontageAnim[];
  style: MontageStyle;
  /** Output frame (format, crop/blur fit, pan). Absent on older projects: the source frame without safe zones. */
  frame?: FrameSettings;
};

/**
 * A zoom on the footage, in source seconds. Without `focus`/`snap` it is the smooth push about the centre of the frame (scale <= 1.05 by house rule).
 * PUNCH (as in Social Assist, plan V3): `snap` makes it a jump-zoom (1.10..1.15, the scale is there from the first frame, it eases out at the end)
 * and `focus` is the point of the FOOTAGE (0..1 of the source picture: a face, a product) that stays where it is while the picture grows around it.
 */
export type Zoom = { start: number; end: number; scale: number; focus?: { x: number; y: number }; snap?: boolean };

export type Rect = { x: number; y: number; w: number; h: number };
export type HitTarget = { type: 'card' | 'overlay' | 'anim'; id: string; rect: Rect };

/** A Claude montage animation on the timeline (source time). Its code lives in the Claude plan (`MontageDoc.claude`). */
export type MontageAnim = {
  name: string; label: string; start: number; end: number; fullscreen: boolean;
  /** where it really paints (frame fractions); captions are never drawn over it */
  box?: { x: number; y: number; w: number; h: number };
  /** texts, colours, numbers as edited by hand (defaults: Claude's props) */
  props?: Record<string, unknown>;
  /** the layer it is clipped to (frame fractions); after a hand edit of font or position the caption guard uses it (the measured box may be stale) */
  layer?: { x: number; y: number; w: number; h: number };
  /** font the owner picked for this plaque (a bundled brand family; overrides the one in Claude's code) */
  font?: string;
  /** hand-dragged shift from where the plaque was planned (fractions of the frame width/height); the same in preview and export */
  offset?: { x: number; y: number };
};
