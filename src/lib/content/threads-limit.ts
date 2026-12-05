/**
 * Publishing guard of «Лента Threads» (playbook rule 8): at most 3 original posts a day, ≥2 h apart, nothing 23:00–06:00 (Riga).
 * Pure: the caller passes the times of the posts already sent to the publish pipeline.
 */
export const THREADS_DAILY_CAP = 3;
export const THREADS_MIN_GAP_MS = 2 * 3_600_000;

const rigaParts = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(d).filter((x) => x.type !== "literal").map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};

export type ThreadsGate = { ok: true } | { ok: false; code: "CAP" | "GAP" | "NIGHT"; message: string };

/** May a post go out at `at`, given the times of the other Threads posts of the same business that are queued or published? */
export function threadsPublishGate(at: Date, others: readonly Date[]): ThreadsGate {
  const mine = rigaParts(at);
  if (mine.hour >= 23 || mine.hour < 6) return { ok: false, code: "NIGHT", message: "С 23:00 до 06:00 посты в Threads не выходят: выберите дневной слот." };
  const sameDay = others.filter((o) => rigaParts(o).day === mine.day);
  if (sameDay.length >= THREADS_DAILY_CAP) return { ok: false, code: "CAP", message: `В этот день уже ${THREADS_DAILY_CAP} поста в Threads: больше трёх в день не отправляем.` };
  if (others.some((o) => Math.abs(o.getTime() - at.getTime()) < THREADS_MIN_GAP_MS)) return { ok: false, code: "GAP", message: "Между постами в Threads нужно не меньше двух часов." };
  return { ok: true };
}
