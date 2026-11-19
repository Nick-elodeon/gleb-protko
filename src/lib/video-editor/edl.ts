/**
 * Edit decision list (EDL) of the AI video editor. Pure: the model (or the rule-based fallback, or the person in the editor)
 * produces an EDL; `checkEdl` validates it against the clip; `applyEdl` turns it into the montage document the existing
 * engine previews and exports (cuts, frame, captions, plaques, zooms, cover). All times are SOURCE seconds (as in the engine).
 */
import { z } from "zod";
import { DEFAULT_POS } from "@/lib/montage/plan-schema";
import { ICON_NAMES } from "@/lib/montage/icons";
import { MAX_ZOOM } from "@/lib/montage/zoom";
import { numbersIn } from "@/lib/montage/plan-facts";
import { groupWords } from "@/lib/montage/grouping";
import type { FrameSettings } from "@/lib/montage/frame";
import type { Card, MontageStyle, Overlay } from "@/lib/montage/types";
import type { MontageDoc } from "./doc";

const sec = z.number().min(0).max(3600);
const unit = z.number().min(0).max(1);

export const EDL_FORMATS = ["reel", "portrait", "square"] as const;

export const EdlSchema = z.object({
  /** What the cut is for, one line (the person's goal, restated). */
  goal: z.string().max(300).default(""),
  format: z.enum(EDL_FORMATS).default("reel"),
  /** Kept pieces of the footage, in play order. `src` is the file index (one file per project → 0). */
  segments: z.array(z.object({
    src: z.number().int().min(0).max(0).default(0), in: sec, out: sec,
    /** Playback speed. The current export plays at 1× only: other values are kept as a note. */
    speed: z.number().min(0.5).max(2).default(1),
    /** Horizontal focus point of the 9:16 reframe, 0 = left, 1 = right. */
    focusX: unit.default(0.5),
    why: z.string().max(200).optional(),
  })).min(1).max(60),
  subtitles: z.object({
    enabled: z.boolean().default(true),
    /** Caption cards: time ranges of the spoken words shown together (text always comes from the transcript). */
    lines: z.array(z.object({ start: sec, end: sec })).max(200).default([]),
    /** Words to highlight with the brand accent (as spoken). */
    emphasis: z.array(z.string().min(1).max(40)).max(30).default([]),
  }).default({ enabled: true, lines: [], emphasis: [] }),
  plaques: z.array(z.object({
    kind: z.enum(["price", "stat", "scene", "iconlabel", "list"]),
    start: sec, end: sec, text: z.string().min(1).max(160),
    tag: z.string().max(60).optional(), sub: z.string().max(90).optional(), chip: z.string().max(40).optional(),
    icon: z.enum(ICON_NAMES as [string, ...string[]]).optional(),
  })).max(20).default([]),
  intro: z.object({ text: z.string().min(1).max(80), tag: z.string().max(60).optional(), hold: z.number().min(0.8).max(6) }).nullable().default(null),
  outro: z.object({ text: z.string().min(1).max(160), hold: z.number().min(1).max(8) }).nullable().default(null),
  zooms: z.array(z.object({ start: sec, end: sec, scale: z.number().min(1).max(MAX_ZOOM) })).max(40).default([]),
  music: z.object({ volume: unit, duck: z.boolean(), duckLevel: unit.default(0.35), fadeIn: z.number().min(0).max(10).default(1), fadeOut: z.number().min(0).max(10).default(1.5), mood: z.string().max(120).optional() }).nullable().default(null),
  cover: z.object({ time: sec, title: z.string().max(60).default("") }).nullable().default(null),
  notes: z.string().max(600).default(""),
});
export type Edl = z.infer<typeof EdlSchema>;

/** Problems of an EDL for this clip (empty = fine). `sourceText` = speech + brief: every number on screen must be in it. */
export function checkEdl(edl: Edl, ctx: { duration: number; sourceText: string }): string[] {
  const issues: string[] = [];
  const d = ctx.duration + 0.05;
  const range = (label: string, a: { start: number; end: number }) => {
    if (a.end <= a.start) issues.push(`${label}: конец раньше начала`);
    if (a.end > d) issues.push(`${label}: выходит за длину ролика (${a.end} > ${ctx.duration.toFixed(2)})`);
  };
  let prevOut = -1, kept = 0;
  edl.segments.forEach((s, i) => {
    range(`segments.${i}`, { start: s.in, end: s.out });
    if (s.in < prevOut - 0.01) issues.push(`segments.${i}: куски должны идти по порядку и не пересекаться`);
    prevOut = Math.max(prevOut, s.out); kept += Math.max(0, s.out - s.in);
  });
  if (kept < 1) issues.push("Оставлено меньше секунды видео");
  edl.subtitles.lines.forEach((l, i) => range(`subtitles.lines.${i}`, l));
  edl.plaques.forEach((p, i) => range(`plaques.${i}`, p));
  edl.zooms.forEach((z2, i) => range(`zooms.${i}`, z2));
  if (edl.cover && edl.cover.time > d) issues.push("cover.time: кадр обложки за пределами ролика");
  const allowed = new Set(numbersIn(ctx.sourceText));
  const onScreen = [edl.intro?.text, edl.intro?.tag, edl.outro?.text, edl.cover?.title, ...edl.plaques.flatMap((p) => [p.text, p.tag, p.sub, p.chip])];
  for (const n of new Set(onScreen.flatMap((t) => numbersIn(t ?? "")))) if (!allowed.has(n)) issues.push(`Число «${n}» не звучит в ролике и не названо в задаче`);
  for (const p of edl.plaques) if ((p.kind === "price" || p.kind === "stat") && !/\d/u.test(p.text)) issues.push(`Плашка ${p.kind} без числа: «${p.text}»`);
  return issues;
}

const norm = (w: string) => w.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Kept segments → cuts (the complement inside the clip), merged and ordered. */
export function cutsOf(segments: Edl["segments"], duration: number): Array<{ start: number; end: number; id: string; origin: "ai"; reason: string }> {
  const keep = [...segments].map((s) => ({ a: Math.max(0, s.in), b: Math.min(duration, s.out) })).filter((s) => s.b > s.a).sort((x, y) => x.a - y.a);
  const merged: Array<{ a: number; b: number }> = [];
  for (const k of keep) { const last = merged.at(-1); if (last && k.a <= last.b + 0.02) last.b = Math.max(last.b, k.b); else merged.push({ ...k }); }
  const cuts: Array<{ start: number; end: number }> = [];
  let t = 0;
  for (const k of merged) { if (k.a - t > 0.04) cuts.push({ start: +t.toFixed(3), end: +k.a.toFixed(3) }); t = k.b; }
  if (duration - t > 0.04) cuts.push({ start: +t.toFixed(3), end: +duration.toFixed(3) });
  return cuts.map((c, i) => ({ ...c, id: `edl${i}`, origin: "ai" as const, reason: "ИИ-монтаж: вне выбранных кусков" }));
}

export type ApplyResult = { doc: MontageDoc; warnings: string[] };

/**
 * EDL → montage document. Captions keep the transcript's words (the EDL only times and highlights them); plaques, intro and
 * outro become overlays in the brand style; the frame takes the EDL format and the weighted focus point.
 */
export function applyEdl(doc: MontageDoc, edl: Edl, brand: { style: MontageStyle; frame: FrameSettings }): ApplyResult {
  const warnings: string[] = [];
  const duration = doc.duration;
  const cuts = cutsOf(edl.segments, duration);
  if (edl.segments.some((s) => s.speed !== 1)) warnings.push("Ускорение/замедление пока не применяется при экспорте: куски будут в обычной скорости.");
  const lastOut = Math.min(duration, Math.max(...edl.segments.map((s) => s.out)));
  const firstIn = Math.max(0, Math.min(...edl.segments.map((s) => s.in)));
  const weight = edl.segments.reduce((n, s) => n + Math.max(0, s.out - s.in), 0) || 1;
  const pan = Math.min(1, Math.max(0, edl.segments.reduce((n, s) => n + s.focusX * Math.max(0, s.out - s.in), 0) / weight));
  const style = doc.style ?? brand.style;

  // captions: the words of the transcript, grouped by the EDL lines where given, by the brand grouping elsewhere
  const emph = new Set(edl.subtitles.emphasis.flatMap((e) => e.split(/\s+/u)).map(norm).filter(Boolean));
  const words = doc.words.map((w) => (emph.size && emph.has(norm(w.text)) ? { ...w, emphasis: true } : w));
  let cards: Card[] = [];
  if (edl.subtitles.enabled && words.length) {
    const used = new Set<number>();
    for (const l of [...edl.subtitles.lines].sort((a, b) => a.start - b.start)) {
      const idx = words.map((w, i) => ({ w, i })).filter(({ w, i }) => !used.has(i) && w.start >= l.start - 0.05 && w.end <= l.end + 0.05).map(({ i }) => i);
      if (!idx.length) continue;
      const from = Math.min(...idx), to = Math.max(...idx);
      for (let i = from; i <= to; i++) used.add(i);
      cards.push({ id: `c${cards.length}`, from, to, start: words[from]!.start, end: words[to]!.end });
    }
    // words the lines did not cover: the brand grouping
    const rest = groupWords(words, style.group).filter((c) => { for (let i = c.from; i <= c.to; i++) if (used.has(i)) return false; return true; });
    cards = [...cards, ...rest].sort((a, b) => a.start - b.start).map((c, i) => ({ ...c, id: `c${i}` }));
  }

  const overlays: Overlay[] = [];
  const hookRule = style.rules.find((r) => r.overlay === "hook"), endRule = style.rules.find((r) => r.overlay === "endcard");
  if (edl.intro) {
    const start = firstIn + 0.1;
    overlays.push({ id: "", kind: "hook", start: +start.toFixed(2), end: +Math.min(lastOut, start + (edl.intro.hold || hookRule?.hold || 2.6)).toFixed(2), ...DEFAULT_POS.hook, text: edl.intro.text, tag: edl.intro.tag, source: { rule: "edl:intro" } });
  }
  for (const p of edl.plaques) overlays.push({ id: "", kind: p.kind, start: p.start, end: Math.min(duration, p.end), ...DEFAULT_POS[p.kind], text: p.text, tag: p.tag, sub: p.sub, chip: p.chip, icon: p.icon, ...(p.kind === "scene" ? { diagram: "none" as const } : {}), source: { rule: "edl" } });
  const captionOff = [...doc.captionOff];
  if (edl.outro) {
    const hold = edl.outro.hold || endRule?.hold || 3;
    const start = Math.max(firstIn, lastOut - hold);
    overlays.push({ id: "", kind: "endcard", start: +start.toFixed(2), end: +lastOut.toFixed(2), ...DEFAULT_POS.endcard, text: edl.outro.text, source: { rule: "edl:outro" } });
    captionOff.push({ start: +start.toFixed(2), end: +lastOut.toFixed(2) });
  }
  const sorted = overlays.filter((o) => o.end - o.start >= 0.3).sort((a, b) => a.start - b.start).map((o, i) => ({ ...o, id: `o${i}` }));

  const music = edl.music && doc.music ? { ...doc.music, volume: edl.music.volume, duck: edl.music.duck, duckLevel: edl.music.duckLevel, fadeIn: edl.music.fadeIn, fadeOut: edl.music.fadeOut } : doc.music;
  if (edl.music && !doc.music) warnings.push(`Музыка: подключите трек во вкладке «Музыка»${edl.music.mood ? ` (настроение: ${edl.music.mood})` : ""} — громкость и приглушение уже выставлены в черновике.`);

  return {
    doc: {
      ...doc, cuts, words, cards, overlays: sorted, captionOff,
      zooms: edl.zooms.filter((z2) => z2.end > z2.start && z2.end <= duration + 0.05).map((z2) => ({ ...z2, end: Math.min(duration, z2.end) })),
      frame: { format: edl.format, fit: brand.frame.fit, pan: +pan.toFixed(3) },
      ...(music ? { music } : {}),
      cover: edl.cover ? { time: Math.min(duration, edl.cover.time), title: edl.cover.title } : doc.cover,
      edl,
    },
    warnings,
  };
}

/**
 * The deterministic fallback (no key, AI refused): keep the clip as cut now, brand frame and captions, the brand outro.
 * Nothing is invented: no hook text, no plaques; the cover is the first kept second.
 */
export function ruleBasedEdl(doc: MontageDoc, o: { format: (typeof EDL_FORMATS)[number]; outro?: { text: string; hold: number } | null; music?: Edl["music"]; maxShotSec?: number }): Edl {
  const cuts = [...(doc.cuts ?? [])].sort((a, b) => a.start - b.start);
  const segments: Edl["segments"] = [];
  let t = 0;
  for (const c of cuts) { if (c.start - t > 0.2) segments.push({ src: 0, in: +t.toFixed(3), out: +c.start.toFixed(3), speed: 1, focusX: doc.frame?.pan ?? 0.5 }); t = Math.max(t, c.end); }
  if (doc.duration - t > 0.2) segments.push({ src: 0, in: +t.toFixed(3), out: +doc.duration.toFixed(3), speed: 1, focusX: doc.frame?.pan ?? 0.5 });
  if (!segments.length) segments.push({ src: 0, in: 0, out: doc.duration, speed: 1, focusX: 0.5 });
  return EdlSchema.parse({
    goal: "", format: o.format, segments,
    subtitles: { enabled: true, lines: [], emphasis: [] },
    outro: o.outro && doc.duration >= 6 ? o.outro : null,
    music: o.music ?? null,
    cover: { time: Math.min(doc.duration, segments[0]!.in + 1), title: "" },
    notes: "Черновик без ИИ: ролик как есть, титры и рамка в стиле бренда, концовка бренда. Плашки и заголовок добавьте вручную.",
  });
}
