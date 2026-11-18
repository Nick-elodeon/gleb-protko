/**
 * The background jobs of M3 (queue `ads-actions`, retryLimit 0). Every job is idempotent: the reconciler never re-sends, a return has a
 * fixed key, a verdict is written once, the chain check only reads. The flags gate everything that could touch a cabinet.
 */
import { loadFeatureFlags } from "@/lib/auth/flags";

export async function runAdsActionsJob(job: string, now = new Date()): Promise<unknown> {
  const f = await loadFeatureFlags();
  switch (job) {
    case "reconcile": { const { reconcile } = await import("./reconciler"); return reconcile(now); }
    case "returns": {
      // no flag → the executor would cancel each return anyway; skip the work
      if (f["ads.actions"] !== true) return { skipped: "flag" };
      const { runDueReturns } = await import("./intent"); return runDueReturns(now);
    }
    case "startup": {
      const { reconcile } = await import("./reconciler");
      const r = await reconcile(now);
      if (f["ads.actions"] !== true) return { reconcile: r };
      const { runDueReturns } = await import("./intent");
      return { reconcile: r, returns: await runDueReturns(now) };
    }
    case "verify": { const { runVerify } = await import("./verify"); return runVerify(now); }
    case "chain": {
      const { verifyChain } = await import("./journal");
      const r = await verifyChain();
      if (!r.ok) {
        const { alertChainBroken } = await import("./alerts");
        await alertChainBroken(r, now);
      }
      return r;
    }
    case "retention": { const { pruneMarketingAiInputs } = await import("@/lib/ai/retention"); return { cleared: await pruneMarketingAiInputs(now) }; }
    case "weekly": {
      if (f["marketing.weekly"] !== true) return { skipped: "flag" };
      const { runWeeklyReports } = await import("@/lib/marketing/weekly");
      return runWeeklyReports(now);
    }
    default: return { skipped: "unknown job" };
  }
}
