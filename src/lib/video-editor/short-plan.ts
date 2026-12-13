/**
 * Live 13.12 (Polar «Just 180 sec», a 4:19 talk + an 8 s b-roll): the director picked 12.56 s and the build FAILED with «ИИ выбрал слишком
 * мало». A short plan is never a failure the person sees:
 *   1. shorter than the target → the director is asked ONCE more, with an explicit «add pieces up to ~N s from the transcripts»;
 *   2. still short but ≥ MIN_ACCEPT_SEC → accepted (a 12 s reel is fine for Instagram), the result says so in a note line;
 *   3. under MIN_ACCEPT_SEC / no usable piece → the best talking stretch by speech density (deterministic, no AI), so there is always a draft.
 * Every step is one journal line. Also: the speech language of the talking clips when «Язык видео» was left at the brand default.
 * Pure (the director call and the cut are injected).
 */
type Lang = "lv" | "ru" | "en";

/** below this a reel is not a reel: the deterministic stretch is used instead */
export const MIN_ACCEPT_SEC = 5;
/** the length the re-ask and the fallback aim at (a long talk) */
export const SHORT_TARGET_SEC = 30;

/** ~N s the re-ask asks for: the talk itself when it is short, else SHORT_TARGET_SEC; never under `minOut` */
export function shortTarget(talkSec: number, minOut: number): number {
  const t = talkSec > 0 ? Math.min(SHORT_TARGET_SEC, talkSec) : SHORT_TARGET_SEC;
  return Math.round(Math.max(minOut, t));
}

/** The explicit instruction of the second (and last) director call. */
export function reaskInstruction(target: number, chosenSec: number, previous: ReadonlyArray<{ clip: number; start: number; end: number }>): string {
  const was = previous.map((s) => `clip=${s.clip} ${s.start}–${s.end}`).join("; ") || "ничего";
  return `Ты выбрал куски на ${chosenSec} с (${was}) — это слишком коротко. Добавь куски из расшифровок выше, чтобы ролик был примерно ${target} с: `
    + `бери целые фразы говорящих клипов, которые раскрывают тему задачи (хук → суть → вывод). Уже выбранные хорошие куски оставь. Верни полный выбор строго по JSON-схеме.`;
}

type Seg = { clip: number; start: number; end: number; why?: string };
type W = { text: string; start: number; end: number };

/**
 * The best talking stretch: in the talking clips, the window of `len` s with the most words (by speech spans when a clip has no words),
 * its edges on word edges. Null when no talking clip has any sound to take. Deterministic.
 */
export function densestStretch(clips: ReadonlyArray<{ duration: number; words: readonly W[]; spans: ReadonlyArray<{ start: number; end: number }> }>, speakers: ReadonlySet<number> | readonly number[], len: number): Seg | null {
  const ks = [...speakers].filter((k) => clips[k] && clips[k].duration > 0);
  let best: { seg: Seg; score: number } | null = null;
  for (const k of ks) {
    const c = clips[k];
    const L = Math.min(len, c.duration);
    const words = c.words.filter((w) => /\p{L}|\p{N}/u.test(w.text));
    const score = (a: number, b: number) => words.length
      ? words.filter((w) => (w.start + w.end) / 2 >= a && (w.start + w.end) / 2 <= b).length
      : c.spans.reduce((n, s) => n + Math.max(0, Math.min(b, s.end) - Math.max(a, s.start)), 0) / 10;
    for (let a = 0; a + L <= c.duration + 1e-6; a += 0.5) {
      const sc = score(a, a + L);
      if (sc > 0 && (!best || sc > best.score)) best = { seg: { clip: k, start: a, end: a + L }, score: sc };
    }
  }
  if (!best) {
    // no word and no voiced span anywhere: the first talking clip's opening (still a draft the person can work on)
    const k = ks[0];
    return k === undefined ? null : { clip: k, start: 0, end: +Math.min(len, clips[k].duration).toFixed(2), why: "fallback" };
  }
  const c = clips[best.seg.clip];
  const inside = c.words.filter((w) => (w.start + w.end) / 2 >= best!.seg.start && (w.start + w.end) / 2 <= best!.seg.end);
  const start = inside.length ? Math.max(0, inside[0].start - 0.1) : best.seg.start;
  const end = inside.length ? Math.min(c.duration, inside[inside.length - 1].end + 0.15) : best.seg.end;
  return { clip: best.seg.clip, start: +start.toFixed(2), end: +end.toFixed(2), why: "fallback" };
}

export type ShortOutcome = "ok" | "reasked" | "short" | "fallback";

/**
 * Settles a director's plan that may be short. `cutOf` assembles the cut of a plan; `reask` is the ONE extra director call (null / a throw =
 * nothing new); `fallback` gives the deterministic plan. Never throws for a short plan.
 */
export async function settleShortPlan<P extends { segments?: Seg[] }, C extends { chosenSec: number }>(o: {
  picks: P; cutOf: (p: P) => C; minOut: number; target: number;
  reask: (instruction: string) => Promise<P | null>; fallback: () => P | null; log: (line: string) => void;
}): Promise<{ picks: P; cut: C; outcome: ShortOutcome }> {
  let picks = o.picks;
  let cut = o.cutOf(picks);
  if (cut.chosenSec >= o.minOut) return { picks, cut, outcome: "ok" };
  o.log(`director: ${cut.chosenSec} s chosen, under ${o.minOut} s — asked once more to add pieces up to ~${o.target} s from the transcripts`);
  try {
    const again = await o.reask(reaskInstruction(o.target, cut.chosenSec, picks.segments ?? []));
    if (again) {
      const c2 = o.cutOf(again);
      o.log(`director (second ask): ${again.segments?.length ?? 0} segment(s), ${c2.chosenSec} s chosen`);
      if (c2.chosenSec > cut.chosenSec) { picks = again; cut = c2; }
    } else o.log("director (second ask): no answer — the first plan stays");
  } catch (e) {
    o.log(`director (second ask): failed — ${String((e as Error)?.message ?? e).slice(0, 160)}; the first plan stays`);
  }
  if (cut.chosenSec >= o.minOut) return { picks, cut, outcome: "reasked" };
  if (cut.chosenSec >= MIN_ACCEPT_SEC) { o.log(`short plan accepted: ${cut.chosenSec} s (≥ ${MIN_ACCEPT_SEC} s) — a short reel, said in the result`); return { picks, cut, outcome: "short" }; }
  const fb = o.fallback();
  if (fb) {
    const c3 = o.cutOf(fb);
    o.log(`fallback (no AI): the densest talking stretch ${(fb.segments ?? []).map((s) => `c${s.clip + 1} ${s.start}–${s.end}`).join(", ")} → ${c3.chosenSec} s`);
    if (c3.chosenSec > cut.chosenSec) return { picks: fb, cut: c3, outcome: "fallback" };
  } else o.log("fallback: no talking stretch to take — the director's plan stays");
  return { picks, cut, outcome: cut.chosenSec >= MIN_ACCEPT_SEC ? "short" : "fallback" };
}

/**
 * The language people speak in the talking clips: the majority of the hearings' languages, weighted by their words; null when nothing
 * was heard well enough (< 3 words in all).
 */
export function majorityLanguage(items: ReadonlyArray<{ language: Lang | string | null | undefined; words: number }>): Lang | null {
  const by = new Map<Lang, number>();
  for (const x of items) if ((x.language === "lv" || x.language === "ru" || x.language === "en") && x.words > 0) by.set(x.language, (by.get(x.language) ?? 0) + x.words);
  const all = [...by.values()].reduce((n, v) => n + v, 0);
  if (all < 3) return null;
  return [...by.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
