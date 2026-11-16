/**
 * «Очистка»: suggestions from deterministic local rules (hesitations, immediate repeats, long quiet gaps, possible breaths).
 * Nothing is cut automatically: every suggestion is a reversible cut with its reason, applied by the person.
 * The meaning-level part (what to show on screen) is the gateway agent `montage_planner`, not this file.
 */
import { suggestFillers, type SpeechLanguage } from "@/lib/montage/filler-suggestions";
import { suggestAdjacentRepeats } from "@/lib/montage/repeat-suggestions";
import { pauseSuggestions, type QuietInterval } from "@/lib/montage/quiet-window-detector";
import { breathCandidates } from "@/lib/montage/breath-candidates";
import { buildTimeMap, type CutRange } from "@/lib/montage/time-map";
import type { QuietWindow } from "@/lib/montage/quiet-window-detector";
import type { Word } from "@/lib/montage/types";

export type CleanupKind = "filler" | "repeat" | "pause" | "breath";
export type CleanupSuggestion = { id: string; kind: CleanupKind; start: number; end: number; wordIds: number[]; label: string; reason: string };

export const CLEANUP_KIND_LABEL: Record<CleanupKind, string> = { filler: "Запинка", repeat: "Повтор", pause: "Пауза", breath: "Вдох" };

export type CleanupInput = {
  words: readonly Word[];
  duration: number;
  language?: SpeechLanguage;
  cuts?: readonly CutRange[];
  /** Quiet intervals from the local audio scan (absent before the scan: pauses are simply not proposed). */
  quiet?: readonly QuietInterval[];
  windows?: readonly QuietWindow[];
  /** Words the person already refused (`dismissed`). */
  dismissed?: ReadonlySet<string>;
};

export function buildCleanup(i: CleanupInput): CleanupSuggestion[] {
  const cuts = i.cuts ?? [];
  const out: CleanupSuggestion[] = [];
  const excluded = new Set<number>();
  for (const f of suggestFillers(i.words, i.language, { existingCuts: cuts })) {
    out.push({ id: `f${f.wordId}`, kind: "filler", start: f.start, end: f.end, wordIds: [f.wordId], label: f.text, reason: f.reason });
    excluded.add(f.wordId);
  }
  for (const r of suggestAdjacentRepeats(i.words, { excludedWordIds: excluded })) {
    if (cuts.some((c) => r.start < c.end && r.end > c.start)) continue;
    out.push({ id: `r${r.wordId}`, kind: "repeat", start: r.start, end: r.end, wordIds: [r.wordId], label: r.text, reason: r.reason });
  }
  if (i.quiet?.length) {
    for (const p of pauseSuggestions(i.quiet, i.words, i.duration, { existingCuts: cuts })) {
      out.push({ id: `p${Math.round(p.start * 100)}`, kind: "pause", start: p.start, end: p.end, wordIds: [], label: `${(p.end - p.start).toFixed(1)} с`, reason: p.reason });
    }
  }
  if (i.windows?.length) {
    for (const b of breathCandidates(i.windows, i.words, i.duration, { existingCuts: cuts })) {
      out.push({ id: `b${Math.round(b.start * 100)}`, kind: "breath", start: b.start, end: b.end, wordIds: [], label: `${(b.end - b.start).toFixed(2)} с`, reason: b.reason });
    }
  }
  return out.filter((s) => !i.dismissed?.has(s.id)).sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The reversible cut for a suggestion (origin `rule`, reason kept). */
export function cutForSuggestion(s: CleanupSuggestion, id: string): CutRange {
  return { id, start: s.start, end: s.end, wordIds: s.wordIds.length ? s.wordIds : undefined, reason: `${CLEANUP_KIND_LABEL[s.kind]}: ${s.reason}`, origin: "rule" };
}

/** Apply the chosen suggestions; refuses a result that would leave no video. Returns the new cut list. */
export function applySuggestions(existing: readonly CutRange[], picked: readonly CleanupSuggestion[], duration: number, nextId: () => string): { ok: true; cuts: CutRange[] } | { ok: false; reason: "EMPTY_OUTPUT" | "INVALID" } {
  const add = picked.filter((s) => !existing.some((c) => s.start < c.end && s.end > c.start)).map((s) => cutForSuggestion(s, nextId()));
  const cuts = [...existing, ...add];
  try { buildTimeMap(duration, cuts); } catch (e) { return { ok: false, reason: (e as Error).message === "EMPTY_OUTPUT" ? "EMPTY_OUTPUT" : "INVALID" }; }
  return { ok: true, cuts };
}

export const suggestionSummary = (list: readonly CleanupSuggestion[]) => {
  const c: Record<CleanupKind, number> = { filler: 0, repeat: 0, pause: 0, breath: 0 };
  let seconds = 0;
  for (const s of list) { c[s.kind]++; seconds += s.end - s.start; }
  return { counts: c, seconds: +seconds.toFixed(1), total: list.length };
};
