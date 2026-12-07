/**
 * «Остановить» for an AI montage run (controller N1, 07.12): every run gets a token; `stop()` invalidates the running token and aborts
 * its network calls (the polling of the AI job). The run checks the token after every await and right before it writes anything —
 * the plan into the project (`onApply`), the rating, the «done» callback that saves an `ai_plan` version — so a plan that arrives after
 * «Остановить» is dropped: the document and the versions stay as they were. (The server job is not cancellable: the paid request has
 * already gone; its result is simply ignored.)
 */
export class RunStopped extends Error {
  constructor() { super("RUN_STOPPED"); this.name = "RunStopped"; }
}

export type RunToken = { readonly n: number; readonly signal: AbortSignal };

export function createRunGate() {
  let n = 0;
  let ctl: AbortController | null = null;
  return {
    /** A new run: the previous one (if any) is invalidated and aborted. */
    start(): RunToken { ctl?.abort(); ctl = new AbortController(); return { n: ++n, signal: ctl.signal }; },
    /** «Остановить»: the running token is dead, its fetches abort. */
    stop(): void { n++; ctl?.abort(); ctl = null; },
    live(t: RunToken): boolean { return t.n === n && !t.signal.aborted; },
    /** Throws RunStopped when the token is no longer live (call after every await and before every write). */
    check(t: RunToken): void { if (t.n !== n || t.signal.aborted) throw new RunStopped(); },
  };
}

/** A stop (ours) or an aborted fetch: not an error for the person. */
export const isStopped = (e: unknown) => e instanceof RunStopped || (e as { name?: string } | null)?.name === "AbortError";
