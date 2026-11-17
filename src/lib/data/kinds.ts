/**
 * Approval kinds of package 5E. Both are decided by the owner only (`canDecide` in approvals/policy.ts), on the web, with a fresh
 * step-up when 2FA is on (the decide route asks for the code), never in a batch (risk high) and never from Telegram.
 * The services are imported lazily (no cycle with the registry).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { KindSpec } from "@/lib/approvals/registry";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DATA_KINDS: Record<string, KindSpec> = {
  "data.delete": {
    label: "Удаление данных клиента", primary: "Удалить без возврата", group: "Данные клиентов",
    /** The plan of the erasure now: a new payment, order or message after the request makes the card «Устарел». */
    version: async (requestId) => {
      if (!UUID.test(requestId)) return null;
      const [r] = await db().select().from(schema.dataRequests).where(eq(schema.dataRequests.id, requestId));
      if (!r?.contactId) return null;
      const { planErasure, planFingerprint } = await import("./erasure");
      const p = await planErasure(r.contactId).catch(() => null);
      if (!p || p.alreadyErased) return null;
      return planFingerprint(p);
    },
    async run(a, ctx) {
      const p = a.payload as { requestId?: string };
      if (!p.requestId || !a.decidedBy) throw new Error("Нет запроса или решающего.");
      if (a.decidedVia !== "web") throw new Error("Стирание подтверждается только на сайте владельцем.");
      const [u] = await db().select({ role: schema.users.role, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, a.decidedBy));
      if (!u?.active || u.role !== "owner") throw new Error("Стирание подтверждает только владелец.");
      const { runErasureRequest } = await import("./requests");
      await runErasureRequest(p.requestId, a.decidedBy);
      void ctx;
    },
  },
  "data.retention": {
    label: "Сроки хранения: удаление старых данных", primary: "Удалить старые данные", group: "Данные клиентов",
    version: async (reportId) => {
      if (!UUID.test(reportId)) return null;
      const [r] = await db().select().from(schema.retentionReports).where(eq(schema.retentionReports.id, reportId));
      if (!r) return null;
      const { retentionFingerprint } = await import("./retention");
      return retentionFingerprint(r.items, r.rules);
    },
    async run(a) {
      const p = a.payload as { reportId?: string };
      if (!p.reportId || !a.decidedBy) throw new Error("Нет отчёта или решающего.");
      if (a.decidedVia !== "web") throw new Error("Удаление по срокам подтверждается только на сайте владельцем.");
      const [u] = await db().select({ role: schema.users.role, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, a.decidedBy));
      if (!u?.active || u.role !== "owner") throw new Error("Удаление по срокам подтверждает только владелец.");
      await db().update(schema.retentionReports).set({ status: "approved", decidedBy: a.decidedBy }).where(eq(schema.retentionReports.id, p.reportId));
      const { executeRetentionReport } = await import("./retention");
      await executeRetentionReport(p.reportId, a.decidedBy);
    },
  },
};
