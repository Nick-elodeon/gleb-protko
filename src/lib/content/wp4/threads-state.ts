/**
 * P2-12 «Лента Threads»: a week that is being written is marked in this browser (business, week, the start and the posts it had),
 * so a reload or a closed tab never looks like «nothing happens» and never starts a second paid run. Pure helpers + localStorage.
 */
export type GenMark = { at: number; sig: string };

const key = (business: string, week: string) => `gp-wp4-threads-gen:${business}:${week}`;
/** How long a mark is trusted: a week is written in about two minutes; after this the page says the run did not come back. */
export const GEN_MAX_MS = 5 * 60_000;

/** The signature of what the week holds: ids with their text length, sorted. A finished run changes it (new drafts replace old ones). */
export const weekSig = (posts: ReadonlyArray<{ id: string; text?: string; status?: string }>) =>
  posts.map((p) => `${p.id}:${p.status ?? ""}:${(p.text ?? "").length}`).sort().join("|");

export function readGen(business: string, week: string, now = Date.now()): GenMark | null {
  try {
    const raw = window.localStorage.getItem(key(business, week));
    if (!raw) return null;
    const m = JSON.parse(raw) as Partial<GenMark>;
    if (typeof m.at !== "number" || typeof m.sig !== "string" || now - m.at > GEN_MAX_MS || m.at > now + 60_000) { window.localStorage.removeItem(key(business, week)); return null; }
    return { at: m.at, sig: m.sig };
  } catch { return null; }
}
export function writeGen(business: string, week: string, mark: GenMark | null): void {
  try { if (mark) window.localStorage.setItem(key(business, week), JSON.stringify(mark)); else window.localStorage.removeItem(key(business, week)); } catch { /* storage blocked: only this tab knows */ }
}

/** What the person sees while the week is written: the step (by the usual timing of the run), seconds, and an estimate bar that never says 100. */
export function genPhase(elapsedMs: number): { key: string; seconds: number; percent: number } {
  const seconds = Math.max(0, Math.round(elapsedMs / 1000));
  const key = seconds < 10 ? "content.wp4.threads.phase.read" : seconds < 90 ? "content.wp4.threads.phase.write" : "content.wp4.threads.phase.check";
  const percent = Math.min(95, Math.max(3, Math.round((seconds / 120) * 100)));
  return { key, seconds, percent };
}
