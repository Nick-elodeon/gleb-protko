/**
 * «Остановить» for an AI montage run (controller N1, 07.12): every run gets a token; `stop()` invalidates the running token and aborts
 * its network calls (the polling of the AI job). The run checks the token after every await and right before it writes anything —
 * the plan into the project, the rating, the «done» step that saves an `ai_plan` version — so a plan that arrives after «Остановить» is
 * dropped. (The server job is not cancellable: the paid request has already gone; its result is ignored.)
 *
 * The orchestration itself (`runMontage`, `startAutoRun`) is plain async code with its effects injected: the hook
 * (content/video/[id]/claude-montage.tsx) passes its own functions, the tests (tests/editor-ui-parity.test.ts) pass recorders.
 */
export class RunStopped extends Error {
  constructor() { super("RUN_STOPPED"); this.name = "RunStopped"; }
}

export type RunToken = { readonly n: number; readonly signal: AbortSignal };
export type RunGate = ReturnType<typeof createRunGate>;

export function createRunGate() {
  let n = 0;
  let active: number | null = null;
  let ctl: AbortController | null = null;
  return {
    /** A new run: the previous one (if any) is invalidated and aborted. */
    start(): RunToken { ctl?.abort(); ctl = new AbortController(); active = ++n; return { n: active, signal: ctl.signal }; },
    /** «Остановить» (and unmount): the running token is dead, its fetches abort, nothing runs. */
    stop(): void { n++; active = null; ctl?.abort(); ctl = null; },
    live(t: RunToken): boolean { return t.n === active && !t.signal.aborted; },
    /** no run is going (after a stop, or none started) */
    idle(): boolean { return active === null; },
    /** a counter that every start and stop changes: compare across an await that is not a run (the auto-claim) */
    epoch(): number { return n; },
    /** Throws RunStopped when the token is no longer live (call after every await and before every write). */
    check(t: RunToken): void { if (t.n !== active || t.signal.aborted) throw new RunStopped(); },
  };
}

/** A stop (ours) or an aborted fetch: not an error for the person. */
export const isStopped = (e: unknown) => e instanceof RunStopped || (e as { name?: string } | null)?.name === "AbortError";

export type Phase = "" | "stills" | "running" | "checking" | "fixing";
export type RunOutcome = "done" | "stopped" | "failed";

/**
 * One AI run (a plan, or a revision): [stills →] the AI call → apply (load, check, fix, write into the project) → done (rating,
 * the saved version, the message). Each step only after the token is checked; the phase goes back to idle however the run ends,
 * unless a newer run owns it. Returns how it ended.
 */
export async function runMontage<S, R>(deps: {
  gate: RunGate;
  setPhase: (p: Phase) => void;
  /** frames for the AI (plan runs); absent for a revision */
  stills?: () => Promise<S>;
  /** the paid AI call with this run's token (its polling aborts on stop) */
  ask: (stills: S | undefined, tk: RunToken) => Promise<R>;
  /** loads, checks and writes the result into the project — checks the token itself before writing */
  apply: (r: R, tk: RunToken) => Promise<void>;
  /** after a complete run only: rating, saved version, message */
  done: (r: R) => void;
  fail: (e: unknown) => void;
  firstPhase?: Phase;
}): Promise<RunOutcome> {
  const { gate, setPhase } = deps;
  const tk = gate.start();
  try {
    let stills: S | undefined;
    if (deps.stills) {
      setPhase(deps.firstPhase ?? "stills");
      stills = await deps.stills();
      gate.check(tk);
      setPhase("running");
    } else setPhase(deps.firstPhase ?? "fixing");
    const r = await deps.ask(stills, tk);
    gate.check(tk);
    await deps.apply(r, tk);
    gate.check(tk);
    deps.done(r);
    return "done";
  } catch (e) {
    if (isStopped(e) || !gate.live(tk)) return "stopped";
    deps.fail(e);
    return "failed";
  } finally {
    if (gate.live(tk) || gate.idle()) setPhase("");
  }
}

/**
 * The automatic start: claim the paid run on the server (once per project), then run — unless «Остановить» came while the claim was
 * on its way (then nothing runs, even when the claim succeeded).
 */
export async function startAutoRun(deps: { gate: RunGate; claim: () => Promise<"claimed" | "taken" | "failed">; run: () => Promise<unknown>; onRefused: (why: "taken" | "failed") => void }): Promise<"started" | "stopped" | "taken" | "failed"> {
  const before = deps.gate.epoch();
  const claim = await deps.claim();
  if (deps.gate.epoch() !== before) return "stopped";
  if (claim !== "claimed") { deps.onRefused(claim); return claim; }
  void deps.run();
  return "started";
}
