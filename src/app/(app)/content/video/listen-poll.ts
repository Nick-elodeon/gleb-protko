/**
 * The polling of /api/video/listen. One failed answer (a 502 while the 2-core server is busy listening) must not stop it: the server goes on
 * listening. Failures are retried with a backoff (3 → 6 → 12 s…); only after `LISTEN_FAIL_BUDGET_MS` of failures in a row does the screen give up
 * («послушаю при сборке» — the build listens anyway). Until then the clips not heard yet keep showing «слушаю…».
 */
export const LISTEN_POLL_MS = 3000;
export const LISTEN_FAIL_BUDGET_MS = 3 * 60_000;
const BACKOFF_MS = [3000, 6000, 12_000];

/** the wait before the next try after the `failures`-th failure in a row (1 = first); null = the budget is spent */
export function listenRetryDelay(failures: number, failingForMs: number): number | null {
  if (failingForMs >= LISTEN_FAIL_BUDGET_MS) return null;
  return BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1];
}

export type ListenPollIO<R> = {
  ask: () => Promise<R>;
  /** an answer; return true to ask again in `LISTEN_POLL_MS` (something is still being listened to) */
  onAnswer: (r: R) => boolean;
  /** the failures are being retried (`retrying`) or the budget is spent (`gaveUp`) */
  onFail: (s: { retrying: boolean; gaveUp: boolean; failures: number }) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  now?: () => number;
  isLive: () => boolean;
};

export async function listenOnce<R>(io: ListenPollIO<R>, st: { failures: number; since: number | null }): Promise<void> {
  const now = io.now ?? Date.now;
  try {
    const r = await io.ask();
    if (!io.isLive()) return;
    st.failures = 0; st.since = null;
    if (io.onAnswer(r)) io.setTimer(() => void listenOnce(io, st), LISTEN_POLL_MS);
  } catch {
    if (!io.isLive()) return;
    st.failures += 1;
    st.since ??= now();
    const wait = listenRetryDelay(st.failures, now() - st.since);
    if (wait == null) { io.onFail({ retrying: false, gaveUp: true, failures: st.failures }); return; }
    io.onFail({ retrying: true, gaveUp: false, failures: st.failures });
    io.setTimer(() => void listenOnce(io, st), wait);
  }
}
