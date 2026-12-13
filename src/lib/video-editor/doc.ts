/**
 * The stored montage document (what `video_versions.doc` holds): `MontageProject` of the engine plus music settings.
 * Everything here arrives from the browser, so it is validated and bounded before it is stored or used.
 * The footage and the music file are never part of it: the footage stays in the browser, the music is a local file or a reference (`music.trackId`) to the business's library.
 */
import { BEAT_KINDS, CAPTION_GROUPS, CAPTION_LOOKS, MONTAGE_GENRES, PLAN_VERSION_V1, PLAN_VERSION_V2, PLAN_VERSION_V3 } from "@/lib/montage/claude/plan";
import { groupWords } from "@/lib/montage/grouping";
import { z } from "zod";
import type { MontageProject } from "@/lib/montage/types";
import { VIDEO_LIMITS } from "./limits";
import { EdlSchema } from "./edl";
import { BUNDLED_FONTS } from "@/lib/content/editor/fonts-catalog";

const num = z.number().finite();
const t = z.number().finite().min(0).max(3600);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/u);
const color = z.string().max(64);
const text = (max: number) => z.string().max(max);

const Word = z.object({ id: z.number().int().min(0), text: text(80), start: t, end: t, emphasis: z.boolean().optional(), raw: text(80).optional(), emphasisSet: z.boolean().optional(), br: z.boolean().optional() });
const Card = z.object({
  id: text(24), from: z.number().int().min(0), to: z.number().int().min(0), start: t, end: t,
  look: text(24).optional(), offset: z.object({ x: num.min(-1).max(1), y: num.min(-1).max(1) }).optional(), hidden: z.boolean().optional(),
});
const Overlay = z.object({
  id: text(24), kind: z.enum(["hook", "price", "stat", "endcard", "scene", "iconlabel", "list"]), start: t, end: t,
  x: num.min(0).max(1), y: num.min(0).max(1), text: text(200),
  tag: text(80).optional(), sub: text(120).optional(), icon: text(40).optional(), chip: text(60).optional(),
  diagram: z.enum(["grow", "none"]).optional(), accent: hex.optional(), scale: num.min(0.3).max(3).optional(),
  source: z.object({ rule: text(40), wordFrom: z.number().int().optional(), wordTo: z.number().int().optional() }).optional(),
});
const Look = z.object({
  id: text(24), name: text(60), sizePct: num.min(1).max(30), weight: num.min(100).max(900), upper: z.boolean(), lineHeight: num.min(0.8).max(2.5),
  color, accent: color, strokeColor: color.optional(), strokePct: num.min(0).max(40).optional(), shadow: z.boolean().optional(),
  chip: z.object({ color, padPct: num.min(0).max(20), radiusPct: num.min(0).max(20) }).optional(),
  align: z.enum(["center", "left"]), y: num.min(0).max(1), x: num.min(0).max(1), maxWidthPct: num.min(20).max(100), maxLines: z.number().int().min(1).max(6),
  wordMode: z.enum(["static", "karaoke", "reveal-pop", "reveal-fade", "reveal-slide", "single"]), enter: z.enum(["none", "fade", "pop", "slide-up"]), exit: z.enum(["none", "fade"]),
});
const Group = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("word") }),
  z.object({ kind: z.literal("count"), n: z.number().int().min(1).max(12) }),
  z.object({ kind: z.literal("pause"), gap: num.min(0).max(5), maxWords: z.number().int().min(1).max(20) }),
  z.object({ kind: z.literal("phrase"), maxWords: z.number().int().min(1).max(20), maxChars: z.number().int().min(5).max(120) }),
  z.object({ kind: z.literal("sentence"), maxChars: z.number().int().min(10).max(200) }),
]);
const Style = z.object({
  id: text(40), name: text(80), fontFamily: text(200),
  palette: z.object({ accent: color, dark: color, light: color, text: color }),
  looks: z.record(z.string().max(24), Look).refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 12, "looks"),
  defaultLook: text(24), hookLook: text(24).optional(), group: Group,
  rules: z.array(z.object({ entity: z.enum(["hook", "price", "stat", "domain", "address", "address+domain"]), overlay: z.enum(["hook", "price", "stat", "endcard", "scene", "iconlabel", "list", "none"]), hold: num.min(0).max(30).optional() })).max(12),
  minGap: num.min(0).max(30), maxPerMinute: num.min(0).max(60),
  emphasis: z.object({ numbers: z.boolean(), terms: z.array(text(60)).max(40) }),
  noPunctuation: z.boolean().optional(),
});
const Cut = z.object({
  start: t, end: t, id: text(40).optional(), wordIds: z.array(z.number().int()).max(3000).optional(), reason: text(300).optional(),
  origin: z.enum(["manual", "ai", "rule"]).optional(),
});

const Box = z.object({ x: num.min(-1).max(2), y: num.min(-1).max(2), w: num.min(0).max(3), h: num.min(0).max(3) });
const Props = z.record(z.string().max(60), z.unknown()).refine((o) => Object.keys(o).length <= 60 && JSON.stringify(o).length <= 20_000, "props");
/** A Claude animation on the timeline (code is in `claude.animations`, matched by name). */
const Anim = z.object({
  name: text(80), label: text(80), start: t, end: t, fullscreen: z.boolean(), box: Box.optional(), layer: Box.optional(), props: Props.optional(),
  /** only the app's bundled brand fonts (no uploads, no names from outside) */
  font: z.string().max(40).refine((f) => BUNDLED_FONTS.some((b) => b.family === f), "font").optional(),
  offset: z.object({ x: num.min(-1).max(1), y: num.min(-1).max(1) }).optional(),
});
const ClaudeRange = z.object({ startSec: num, endSec: num, reason: text(300) });
/** The Claude montage plan this version came from: code of the animations (runs only in the sandbox iframe) and Claude's settings. */
export const ClaudePlanSchema = z.object({
  summary: text(4000),
  cuts: z.array(ClaudeRange).max(200),
  captions: z.object({ top: num, uppercase: z.boolean(), accentWords: z.array(text(80)).max(200), fontSize: num, hiddenRanges: z.array(ClaudeRange).max(100).default([]),
    look: z.enum(CAPTION_LOOKS).optional(), group: z.enum(CAPTION_GROUPS).optional() }),
  animations: z.array(z.object({
    name: text(80), title: text(80).optional(), startSec: num, endSec: num, fullscreen: z.boolean(),
    left: num, top: num, width: num, height: num, props: Props, code: text(30_000), js: text(60_000).optional(),
    box: Box.optional(), layer: Box.optional(),
  })).max(40),
  // Plan V2/V3 (as in SA): all optional, a V1 plan has none of them. planVersion decides which rules and schema a revision uses.
  planVersion: z.enum([PLAN_VERSION_V1, PLAN_VERSION_V2, PLAN_VERSION_V3]).optional(), genre: z.enum(MONTAGE_GENRES).optional(),
  beats: z.partialRecord(z.enum(BEAT_KINDS), z.object({ startSec: num, endSec: num, pattern: text(40).optional(), burnedIn: z.boolean().optional() })).optional(),
  zooms: z.array(z.object({ startSec: num, endSec: num, scale: num, snap: z.boolean().optional(), focus: z.object({ x: num.min(0).max(1), y: num.min(0).max(1) }).optional() })).max(40).optional(),
  keepPauses: z.array(z.object({ startSec: num, endSec: num })).max(40).optional(),
  limits: z.array(text(200)).max(8).optional(),
});

/**
 * The owner's own material over the montage (a photo or a video of the business's materials): the picture covers the frame from
 * `start` to `end` (source seconds, like plaques); `from` is where a video insert begins inside its file. The speech keeps
 * running under it (B-roll) unless `mute` is on — then the source sound is silent there and only the music plays («в разрез»).
 */
export const InsertSchema = z.object({
  id: text(40), assetId: z.string().uuid(), kind: z.enum(["photo", "video"]), name: text(200),
  start: t, end: t, from: t.optional(), mute: z.boolean().optional(),
  /** length of the insert's own file, seconds: a trim or a stretch never runs past its last frame (b-roll clips, 07.12) */
  srcDur: t.optional(),
  /** soft fade in and out (b-roll of «Ролик из материалов» has it on; a toggle in the editor) */
  fade: z.boolean().optional(),
});
export type MontageInsert = z.infer<typeof InsertSchema>;

export const MusicSettings = z.object({
  /** Track name (a hint for «подключите трек снова» when the file is local only). */
  name: text(200),
  /** A track of the business's music library (`music_tracks.id`): any device fetches it from the server. Without it the track is a local file of this browser. */
  trackId: z.string().uuid().optional(), volume: num.min(0).max(1), fadeIn: num.min(0).max(10), fadeOut: num.min(0).max(10),
  /** Lower the music under speech. */
  duck: z.boolean(), duckLevel: num.min(0).max(1),
});
export type MusicSettings = z.infer<typeof MusicSettings>;
export const DEFAULT_MUSIC: Omit<MusicSettings, "name"> = { volume: 0.35, fadeIn: 1, fadeOut: 1.5, duck: true, duckLevel: 0.35 };

export const MontageDocSchema = z.object({
  duration: num.positive().max(3600),
  speechLanguage: z.enum(["lv", "ru", "en"]).optional(),
  /**
   * The person picked «Язык видео» (09.12, WP-3 F3): set by the editor's language card / «Сделать титры». A language only seeded from the
   * post (post.language) or the brand default (WP-1: ensureProjectForPost, stored with false) is a guess: before recognising speech the
   * editor shows the card and waits for one press.
   */
  speechLanguageConfirmed: z.boolean().optional(),
  /** Language of the subtitles on screen when it differs from the speech (Russian speech, Latvian subtitles). */
  captionLanguage: z.enum(["lv", "ru", "en"]).optional(),
  /**
   * Stored subtitle tracks: the words on screen and the plaque texts per language. Switching the language takes them from here at
   * once (no AI, no re-montage); the original transcript is kept as the track of the speech language.
   */
  tracks: z.partialRecord(z.enum(["lv", "ru", "en"]), z.object({
    words: z.array(text(80)).max(3000),
    plaques: z.record(text(80), Props).optional(),
    /** which transcript the track belongs to (word count + timings): a new transcript makes old tracks unusable */
    key: text(40).optional(),
  })).optional(),
  cuts: z.array(Cut).max(500).optional(),
  /** Split points of the main video set on the timeline («Разрезать здесь», source seconds): they only divide the «Видео» row into pieces. */
  videoSplits: z.array(t).max(300).optional(),
  captionOmittedWordIds: z.array(z.number().int()).max(3000).optional(),
  words: z.array(Word).max(3000),
  cards: z.array(Card).max(3000),
  overlays: z.array(Overlay).max(80),
  zooms: z.array(z.object({ start: t, end: t, scale: num.min(1).max(1.15), snap: z.boolean().optional(), focus: z.object({ x: num.min(0).max(1), y: num.min(0).max(1) }).optional() })
    // a smooth push stays within the house limit 1.05; only a punch (snap) may go to 1.15
    .refine((z0) => z0.snap === true || z0.scale <= 1.05, "zoom")).max(60),
  captionOff: z.array(z.object({ start: t, end: t })).max(40),
  style: Style,
  frame: z.object({ format: z.enum(["reel", "square", "portrait", "source"]), fit: z.enum(["cover", "blur"]), pan: num.min(0).max(1) }).optional(),
  music: MusicSettings.optional(),
  /** Template used as the starting point (video-editor/templates.ts). */
  template: text(24).optional(),
  /** Reels cover: the source second of the frame and the title drawn on it. */
  cover: z.object({ time: t, title: text(60) }).optional(),
  /** The last AI-montage draft (EDL) this version was made from; the owner edits it in «ИИ-монтаж». */
  edl: EdlSchema.optional(),
  /** Claude montage: animations on the timeline + the plan with their code. */
  anims: z.array(Anim).max(40).optional(),
  claude: ClaudePlanSchema.optional(),
  /** SA removedPunches: punch zooms the person removed (source seconds); an AI revision never brings them back. Undo of the removal drops the entry with it. */
  removedPunches: z.array(z.object({ start: t, end: t })).max(100).optional(),
  /** Music quieter on a stretch («Приглушить музыку здесь»): source seconds, `level` 0..1 of the track volume. */
  musicDips: z.array(z.object({ start: t, end: t, level: num.min(0).max(1) })).max(40).optional(),
  /** Photos / videos of the business's materials over the montage («Свой материал»). */
  inserts: z.array(InsertSchema).max(30).optional(),
  /** The source as a material of the business (pool asset): any device loads the footage from the server. */
  sourceAssetId: z.string().uuid().optional(),
  /**
   * Polar: the person confirmed the client agreed that the speech may be transcribed and translated by the AI (one tick at the
   * start of the montage). Kept with the montage so the caption language can be switched later; the owner's flag is not touched.
   */
  speechConsent: z.object({ at: text(40) }).optional(),
  /**
   * An automatic montage the owner already asked for («Ролик из материалов»): the editor runs it by itself the first time the project
   * opens on any link (not only right after the redirect), with the owner's task, the genre the director chose and the frames already
   * allowed. The editor drops the field when the run starts, so the saved version never starts a second paid run.
   */
  autoMontage: z.object({ request: text(2000), genre: z.enum(MONTAGE_GENRES).optional(), frames: z.boolean(), at: text(40),
    /** «Язык титров» picked on the start screen when it differs from the speech: the captions are translated after the montage */
    captionLanguage: z.enum(["lv", "ru", "en"]).optional() }).optional(),
  /**
   * «Видео уже смонтировано — не резать» (owner 10.12): the whole clip stays as it is — the automatic montage and its revisions add only
   * graphics, captions and music; any cut they return is dropped.
   */
  keepWhole: z.boolean().optional(),
  /**
   * What the server build found about the speech when it saved the project without words (never a silent empty result):
   * «no_speech» — no voice in the sound; «failed» — there is voice, recognition gave nothing. Gone once there are words.
   */
  buildSpeech: z.enum(["ok", "no_speech", "failed"]).optional(),
  /** The server build's journal (stages, engines, the director's picks, b-roll decisions): the next failure is explainable. */
  buildLog: z.array(text(300)).max(80).optional(),
});
export type MontageDoc = z.infer<typeof MontageDocSchema>;

export type DocProblem = { ok: false; error: string };

/** Validate an untrusted document: shape, ranges, word order, card/cut ranges, byte size. */
export function parseDoc(raw: unknown): { ok: true; doc: MontageDoc } | DocProblem {
  const r = MontageDocSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    return { ok: false, error: `Проект монтажа не прошёл проверку: ${i.path.join(".") || "документ"} — ${i.message}.` };
  }
  const d = r.data;
  if (JSON.stringify(d).length > VIDEO_LIMITS.maxDocBytes) return { ok: false, error: "Проект монтажа слишком большой." };
  const ids = new Set<number>();
  for (const w of d.words) {
    if (ids.has(w.id)) return { ok: false, error: "В расшифровке повторяются номера слов." };
    ids.add(w.id);
    if (w.end <= w.start || w.end > d.duration + 0.5) return { ok: false, error: "Время слова выходит за длительность ролика." };
  }
  for (const c of d.cards) if (c.to < c.from || c.to >= d.words.length || c.end <= c.start) return { ok: false, error: "Титры указывают на несуществующие слова." };
  for (const o of d.overlays) if (o.end <= o.start || o.end > d.duration + 0.5) return { ok: false, error: "Плашка выходит за длительность ролика." };
  for (const c of d.cuts ?? []) if (c.end <= c.start || c.end > d.duration + 0.001) return { ok: false, error: "Вырез выходит за длительность ролика." };
  for (const z of d.zooms) if (z.end <= z.start) return { ok: false, error: "Наезд задан неверно." };
  for (const a of d.anims ?? []) if (a.end <= a.start || a.end > d.duration + 0.5) return { ok: false, error: "Анимация выходит за длительность ролика." };
  for (const x of d.musicDips ?? []) if (x.end <= x.start) return { ok: false, error: "Приглушение музыки задано неверно." };
  for (const x of d.inserts ?? []) if (x.end <= x.start || x.end > d.duration + 0.5) return { ok: false, error: "Вставка выходит за длительность ролика." };
  if (!d.style.looks[d.style.defaultLook]) return { ok: false, error: "В стиле титров нет основного вида." };
  return { ok: true, doc: d };
}

/** Doc → editor project. Words without caption cards (a draft from pool videos made before 28.11) get the cards now. */
export const toProject = (d: MontageDoc): MontageProject => ({
  ...d, cuts: d.cuts ?? [], zooms: d.zooms, captionOff: d.captionOff,
  cards: d.cards.length || !d.words.length ? d.cards : groupWords(d.words as MontageProject["words"], (d.style as MontageProject["style"]).group),
}) as MontageProject;

/** Short facts about a doc for lists and version rows. */
export function docSummary(d: MontageDoc): { words: number; cuts: number; overlays: number; cards: number; seconds: number } {
  const cutSec = (d.cuts ?? []).reduce((n, c) => n + (c.end - c.start), 0);
  return { words: d.words.length, cuts: (d.cuts ?? []).length, overlays: d.overlays.length, cards: d.cards.length, seconds: Math.max(0, +(d.duration - cutSec).toFixed(2)) };
}
