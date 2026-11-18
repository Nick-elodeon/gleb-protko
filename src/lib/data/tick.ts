/**
 * The daily job of 5E (pg-boss `data-retention`, 03:20 Riga). Order: reminders for open client requests, leftover files of erased
 * clients, then the retention DRY RUN. It never deletes personal data by itself: it writes a report and asks the owner in «Решения».
 */
import { loadFeatureFlags } from "../auth/flags";
import { finishStorageCleanup } from "./erasure";
import { syncRequestReminders } from "./requests";
import { buildRetentionReport, syncRetentionReports } from "./retention";

export type TickResult = { reminders: number; files: number; reports: number; report: string; consentRenewals?: number; poolRetention?: number };

export async function runDataRetentionTick(now = new Date()): Promise<TickResult> {
  const flags = await loadFeatureFlags();
  const out: TickResult = { reminders: 0, files: 0, reports: 0, report: "off" };
  if (flags["data.wizard"] !== false) {
    out.reminders = await syncRequestReminders();
    out.files = await finishStorageCleanup().catch(() => 0);
  }
  if (flags["data.retention"] !== false) {
    out.reports = await syncRetentionReports();
    const r = await buildRetentionReport(now);
    out.report = r.status;
  }
  // M1-11: 24-month renewal of photo consents (task for the owner), pool materials with people and no consent for 24+ months (a task, nothing is deleted).
  {
    const { syncConsentRenewals, syncPoolRetentionTask } = await import("../pool/consent");
    out.consentRenewals = await syncConsentRenewals(now).catch((e) => { console.error("[pool] renewals", e); return 0; });
    out.poolRetention = await syncPoolRetentionTask(now).catch((e) => { console.error("[pool] retention", e); return 0; });
  }
  return out;
}
