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

/**
 * The run this page started has finished: a feed draft was written after the run began (its own result), not merely «the week changed»
 * (an approval in another tab changes the week too). 5 s of slack for clock skew between the browser and the server.
 */
export const runSaved = (posts: ReadonlyArray<{ fromPlan?: boolean; createdAt?: string | null }>, mark: GenMark) =>
  posts.some((p) => !p.fromPlan && !!p.createdAt && Date.parse(p.createdAt) >= mark.at - 5000);

/**
 * Round 6: «Лента Threads» said «По ритму недели — 5 постов, сейчас готово 7» and «Постов: 7» while the plan said «5 для Threads».
 * The week's posts are two sets: the plan's Threads ideas (`fromPlan`, the plan's «N для Threads») and the posts written here («свои»).
 * Every count on the page names both when both exist: «7: 5 из плана + 2 своих».
 */
export function threadsWeekCount(posts: ReadonlyArray<{ fromPlan?: boolean }>): { total: number; fromPlan: number; own: number; split: boolean } {
  const fromPlan = posts.filter((p) => p.fromPlan).length;
  const own = posts.length - fromPlan;
  return { total: posts.length, fromPlan, own, split: fromPlan > 0 && own > 0 };
}

/** A lost answer (no connection, a gateway timeout) says nothing about the run on the server: keep waiting for it, never start a second paid one. */
export const answerLost = (e: unknown) => {
  const x = e as { status?: number; kind?: string; name?: string } | null;
  if (!x) return false;
  if (x.name === "AbortError") return true;
  return x.kind === "network" || x.status === 0 || x.status === 502 || x.status === 503 || x.status === 504;
};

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
