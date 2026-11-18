/**
 * Approval kinds of M4 (MARKETING-PLAN 5.8б):
 *   ads.emergency_stop    «Снять аварийный стоп» asked by a manager / the delegate: the owner (2FA, web only) or the delegate (D-55) decides;
 *                         run = release + resume of the chosen campaigns that worked before the stop (src/lib/ads/killswitch.ts).
 *   ads.ip_exclude        add / remove exact-IP exclusions of a Google campaign (src/lib/ads/protect/ipx.ts); web + 2FA.
 *   ads.autopause_confirm «Оставить на паузе» after an autopause: safe (keeps a pause), Telegram buttons allowed; expires at the return.
 * This file does not import the registry (no cycle): registry.ts loops over M4_KINDS.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { KindSpec } from "@/lib/approvals/registry";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const group = "Реклама: изменения в кабинетах";

export const M4_KINDS: Record<string, KindSpec> = {
  "ads.emergency_stop": {
    label: "Снять аварийный стоп", primary: "Снять стоп и возобновить", group,
    // released meanwhile (by the owner in the wizard) → «Устарел»
    version: async (id) => {
      if (!UUID.test(id)) return null;
      const [e] = await db().select({ r: schema.adsStopEvents.releasedAt }).from(schema.adsStopEvents).where(eq(schema.adsStopEvents.id, id));
      return e ? (e.r ? "released" : "open") : null;
    },
    run: async (a) => {
      const p = a.payload as { scope?: string; objectIds?: string[] };
      if (!a.decidedBy || !p.scope) throw new Error("В решении нет охвата или того, кто решил.");
      const [u] = await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, a.decidedBy));
      const { releaseAndResume } = await import("@/lib/ads/killswitch");
      const r = await releaseAndResume({ userId: a.decidedBy, name: u?.name ?? null }, p.scope as "polar", Array.isArray(p.objectIds) ? p.objectIds : []);
      const bad = Object.values(r.results).filter((x) => x.status === "failed" || x.status === "cancelled");
      if (bad.length) throw new Error(`Стоп снят, но не всё возобновлено: ${bad.map((b) => b.message).join("; ")}`.slice(0, 500));
    },
  },
  "ads.ip_exclude": {
    label: "Исключение IP", primary: "Применить", group,
    run: async (a) => { const { runIpExclude } = await import("@/lib/ads/protect/ipx"); await runIpExclude(a); },
  },
  "ads.autopause_confirm": {
    label: "Оставить на паузе", primary: "Оставить на паузе", group, telegramButtons: true,
    run: async (a) => {
      const { runAutopauseConfirm } = await import("@/lib/ads/protect/actions");
      await runAutopauseConfirm(String((a.payload as { alertId?: string }).alertId ?? a.entityId), a.decidedBy);
    },
  },
};
