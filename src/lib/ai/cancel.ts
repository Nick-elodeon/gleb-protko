/**
 * Cancellation of a paid run (SA local-carousel-generation / carousel-artwork: a `signal` checked between slides and passed into every
 * paid call). The run sets its AbortSignal in scope (`withCancel`); every model / image call of the AI gateway made inside the scope
 * gets it (merged with its own timeout), and the run's code checks `throwIfCancelled()` between steps. A cancelled run throws
 * `RunCancelled`: no manual task, no retry, nothing committed.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export class RunCancelled extends Error {
  constructor(message = "Остановлено") { super(message); this.name = "RunCancelled"; }
}

const scope = new AsyncLocalStorage<{ signal: AbortSignal }>();

/** Run `fn` with `signal` as the cancellation signal of every paid call inside it. */
export function withCancel<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return scope.run({ signal }, fn);
}

/** The cancellation signal of the current run, if any. */
export const currentSignal = (): AbortSignal | undefined => scope.getStore()?.signal;

export const isCancelled = () => Boolean(currentSignal()?.aborted);

/** Between steps: stop here when the run was cancelled. */
export function throwIfCancelled(): void {
  if (currentSignal()?.aborted) throw new RunCancelled();
}

export const isRunCancelled = (e: unknown): e is RunCancelled => e instanceof RunCancelled || (e as { name?: string } | null)?.name === "RunCancelled";
