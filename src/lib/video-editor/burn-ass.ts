/**
 * «Готовый ролик + титры» on the server, step 1 (pure): recognised words → caption cards → an ASS file for libass (ffmpeg).
 * No browser, no editor: the file is burned into the picture by burn-captions.ts.
 *
 * Look (kept close to the editor's brand captions: big bold Manrope, white with a black outline, no box):
 *  - the canvas is 1080×1920 (the output of `processReel` / the montage proxy), the ASS PlayRes is the same, so sizes are real pixels;
 *  - Reels safe zones: nothing in the top 250 px, the bottom 340 px (caption / buttons of the app) and the right 140 px (the icon column);
 *    the text block sits in the lower third (y 1280..1580), centred;
 *  - Manrope Bold (assets/fonts, copied into the image) covers Cyrillic and every Latvian letter (checked with fc-query).
 */
export type CapWord = { text: string; start: number; end: number };
export type CapCard = { start: number; end: number; text: string };

export const CANVAS = { w: 1080, h: 1920 } as const;
/** Reels UI zones (px of the 1080×1920 canvas) the captions never enter. */
export const SAFE = { top: 250, bottom: 340, right: 140, left: 90 } as const;

export const CAPTION_LOOK = {
  font: "Manrope",
  size: 82,
  outline: 7,
  /** distance of the text block's last line from the canvas bottom: inside the lower third, above the app's bottom bar */
  marginV: 420,
  maxCharsLine: 18,
  maxLines: 2,
  maxWords: 5,
  /** a pause this long ends a card */
  gap: 0.55,
  /** a card stays this long after its last word (never into the next card) */
  hold: 0.3,
  /** the shortest time a card is on screen */
  minShow: 0.6,
  /** the card appears a hair before its first word */
  lead: 0.05,
} as const;

export type SplitOpts = Partial<Pick<typeof CAPTION_LOOK, "maxCharsLine" | "maxLines" | "maxWords" | "gap" | "hold" | "minShow" | "lead">>;

const HARD_END = /[.!?…]["»”')\]]*$/u;
const SOFT_END = /[,;:–—-]["»”')\]]*$/u;

/** Words without text or with broken times never reach the screen. */
export function usableWords(words: readonly CapWord[], duration?: number): CapWord[] {
  const out = words
    .map((w) => ({ text: String(w.text ?? "").replace(/\s+/gu, " ").trim(), start: Number(w.start), end: Number(w.end) }))
    .filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end) && w.start >= 0)
    .sort((a, b) => a.start - b.start);
  for (const w of out) if (w.end <= w.start) w.end = w.start + 0.12;
  return duration && duration > 0 ? out.filter((w) => w.start < duration) : out;
}

/**
 * Words → cards (one on-screen phrase each): ≤ `maxWords` words and ≤ `maxCharsLine × maxLines` characters; a sentence end or a pause
 * closes a card; a comma closes it once it already holds a few words. Times: a card shows from just before its first word to just after
 * its last (never past the next card's start, never past the video's end), at least `minShow` when the next card leaves room.
 */
export function splitCards(input: readonly CapWord[], duration?: number, o: SplitOpts = {}): CapCard[] {
  const L = { ...CAPTION_LOOK, ...o };
  const words = usableWords(input, duration);
  const maxChars = L.maxCharsLine * L.maxLines;
  const groups: CapWord[][] = [];
  let cur: CapWord[] = [];
  const chars = (ws: readonly CapWord[]) => ws.reduce((n, w) => n + w.text.length, 0) + Math.max(0, ws.length - 1);
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev && (w.start - prev.end >= L.gap || cur.length >= L.maxWords || chars([...cur, w]) > maxChars)) { groups.push(cur); cur = []; }
    cur.push(w);
    if (HARD_END.test(w.text) || (SOFT_END.test(w.text) && (cur.length >= 3 || chars(cur) >= 14))) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur);
  const cards: CapCard[] = groups.map((g) => ({ start: g[0].start, end: g[g.length - 1].end, text: g.map((w) => w.text).join(" ") }));
  // timing: lead before the first word, hold after the last, a minimum on screen — all inside the room the neighbours leave
  const end = duration && duration > 0 ? duration : Infinity;
  const starts = cards.map((c, i) => {
    const prevEnd = i > 0 ? cards[i - 1].end : 0;
    // the lead never reaches back into the previous card's last word
    return Math.max(0, i > 0 && prevEnd < c.start ? Math.max(c.start - L.lead, prevEnd + 0.02) : c.start - (i > 0 ? 0 : L.lead));
  });
  return cards.map((c, i) => {
    const start = starts[i];
    const nextStart = i + 1 < cards.length ? starts[i + 1] - 0.02 : end;
    let stop = Math.min(c.end + L.hold, nextStart, end);
    if (stop - start < L.minShow) stop = Math.min(start + L.minShow, nextStart, end);
    return { start: +start.toFixed(3), end: +Math.max(stop, start + 0.1).toFixed(3), text: c.text };
  }).filter((c, i, a) => c.end > c.start && (i === 0 || c.start >= a[i - 1].end - 0.001));
}

/** Break a card into ≤ `maxLines` balanced lines of ≤ `maxCharsLine` characters where it can (a single long word stays whole). */
export function wrapLines(text: string, maxCharsLine: number = CAPTION_LOOK.maxCharsLine, maxLines: number = CAPTION_LOOK.maxLines): string[] {
  const t = text.replace(/\s+/gu, " ").trim();
  if (t.length <= maxCharsLine || maxLines < 2) return [t];
  const ws = t.split(" ");
  if (ws.length < 2) return [t];
  let best: { at: number; cost: number } | null = null;
  for (let at = 1; at < ws.length; at++) {
    const a = ws.slice(0, at).join(" "), b = ws.slice(at).join(" ");
    const cost = Math.max(a.length, b.length) + (Math.max(a.length, b.length) > maxCharsLine ? 100 : 0);
    if (!best || cost < best.cost) best = { at, cost };
  }
  const at = best!.at;
  return [ws.slice(0, at).join(" "), ws.slice(at).join(" ")];
}

/** ASS time h:mm:ss.cc */
export function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

/** Text safe for an ASS dialogue line: no override blocks, no backslash codes, no line breaks of its own. */
export function assEscape(s: string): string {
  return s.replace(/[\\]/gu, "").replace(/\{/gu, "(").replace(/\}/gu, ")").replace(/[\r\n]+/gu, " ");
}

/** The whole .ass file of a list of cards. */
export function buildAss(cards: readonly CapCard[], o: { font?: string; size?: number; marginV?: number; outline?: number; w?: number; h?: number } = {}): string {
  const L = CAPTION_LOOK;
  const w = o.w ?? CANVAS.w, h = o.h ?? CANVAS.h;
  const font = o.font ?? L.font, size = o.size ?? L.size, marginV = o.marginV ?? L.marginV, outline = o.outline ?? L.outline;
  const head = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${w}`, `PlayResY: ${h}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "YCbCr Matrix: None", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // white text, black outline, a soft shadow; bottom-centre; side margins keep the right icon column free (symmetric so the text stays centred)
    `Style: Cap,${font},${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},2,2,${SAFE.right},${SAFE.right},${marginV},1`, "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const lines = cards.map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Cap,,0,0,0,,${wrapLines(c.text).map(assEscape).join("\\N")}`);
  return `${[...head, ...lines].join("\n")}\n`;
}

/** Words → the .ass text (what the job writes to disk). */
export const assFromWords = (words: readonly CapWord[], duration?: number, o: SplitOpts = {}) => buildAss(splitCards(words, duration, o));
