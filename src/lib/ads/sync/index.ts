export { runMetaSync, SYNC_JOBS, BACKFILL_DAYS, FIRST_BACKFILL_DAYS, type SyncJob, type SyncOpts, type AccountResult } from "./run";
export { localDay, localHour, dayAdd } from "./shared";

/** First enable of a cabinet: the rate (if it is not in EUR), structure, then 30 days of insights and the breakdowns. Fire and forget. */
export async function queueInitialSync(accountExternalId: string): Promise<void> {
  const { enqueue, Q } = await import("@/lib/queue");
  for (const job of ["fx", "structure", "backfill", "breakdowns", "activities"] as const)
    await enqueue(Q.adsSyncMeta, { job, accountId: job === "fx" ? undefined : accountExternalId }, { singletonKey: `ads-sync:${job}:${accountExternalId}:init` });
}
