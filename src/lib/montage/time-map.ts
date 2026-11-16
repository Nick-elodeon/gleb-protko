/** Non-destructive source-time cuts. All ranges are half-open [start, end). */
export type CutRange = {
  start: number;
  end: number;
  /** Stable identity/provenance live in the project manifest; the derived map uses geometry only. */
  id?: string;
  wordIds?: number[];
  reason?: string;
  origin?: 'manual' | 'ai' | 'rule';
};
export type KeptSegment = { sourceStart: number; sourceEnd: number; outputStart: number; outputEnd: number };
export type TimeMap = { sourceDuration: number; outputDuration: number; cuts: CutRange[]; kept: KeptSegment[] };

const EPS = 1e-6;

export function buildTimeMap(sourceDuration: number, ranges: readonly CutRange[]): TimeMap {
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error('INVALID_SOURCE_DURATION');
  const sorted = ranges.map(({ start, end }) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > sourceDuration || end - start <= EPS) {
      throw new Error('INVALID_CUT_RANGE');
    }
    return { start, end };
  }).sort((a, b) => a.start - b.start || a.end - b.end);

  const cuts: CutRange[] = [];
  for (const range of sorted) {
    const last = cuts.at(-1);
    if (last && range.start <= last.end + EPS) last.end = Math.max(last.end, range.end);
    else cuts.push({ ...range });
  }

  const kept: KeptSegment[] = [];
  let sourceCursor = 0;
  let outputCursor = 0;
  for (const cut of [...cuts, { start: sourceDuration, end: sourceDuration }]) {
    if (cut.start - sourceCursor > EPS) {
      const length = cut.start - sourceCursor;
      kept.push({ sourceStart: sourceCursor, sourceEnd: cut.start, outputStart: outputCursor, outputEnd: outputCursor + length });
      outputCursor += length;
    }
    sourceCursor = cut.end;
  }
  if (outputCursor <= EPS) throw new Error('EMPTY_OUTPUT');
  return { sourceDuration, outputDuration: outputCursor, cuts, kept };
}

/** A source timestamp strictly inside a removed range has no output position. */
export function sourceToOutput(map: TimeMap, sourceTime: number): number | null {
  if (!Number.isFinite(sourceTime) || sourceTime < 0 || sourceTime > map.sourceDuration) return null;
  if (sourceTime === map.sourceDuration) return map.outputDuration;
  const segment = map.kept.find(s => sourceTime >= s.sourceStart && sourceTime < s.sourceEnd);
  return segment ? segment.outputStart + sourceTime - segment.sourceStart : null;
}

/** At a join, the output timestamp resolves to the first frame after the cut. */
export function outputToSource(map: TimeMap, outputTime: number): number | null {
  if (!Number.isFinite(outputTime) || outputTime < 0 || outputTime > map.outputDuration) return null;
  if (outputTime === map.outputDuration) return map.kept.at(-1)!.sourceEnd;
  const segment = map.kept.find(s => outputTime >= s.outputStart && outputTime < s.outputEnd);
  return segment ? segment.sourceStart + outputTime - segment.outputStart : null;
}

/** Split a source interval at cuts and return only its surviving output intervals. */
export function projectInterval(map: TimeMap, start: number, end: number): CutRange[] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > map.sourceDuration || end < start) {
    throw new Error('INVALID_SOURCE_INTERVAL');
  }
  return map.kept.flatMap(s => {
    const from = Math.max(start, s.sourceStart);
    const to = Math.min(end, s.sourceEnd);
    return to - from > EPS ? [{ start: s.outputStart + from - s.sourceStart, end: s.outputStart + to - s.sourceStart }] : [];
  });
}
