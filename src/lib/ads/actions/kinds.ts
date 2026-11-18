/**
 * Approval kinds of cabinet actions (MARKETING-PLAN 5.8б): `ads.pause`, `ads.resume`, `ads.budget`, `ads.negative`, `ads.keyword`,
 * `ads.revert`. `version` = the stored fingerprint of the object (the sync refreshes it; a change in the cabinet → «Устарел»);
 * `run` = the executor (fresh re-read, limits, kill switch, one call). Only `ads.pause` may carry Telegram buttons (safe direction,
 * a second confirmation screen in the same message); everything that brings spend back is web + 2FA (auth/danger.ts).
 * This file does not import the approvals registry (no cycle): registry.ts loops over ADS_KINDS.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { KindSpec } from "@/lib/approvals/registry";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function objectVersion(id: string): Promise<string | null> {
  if (!UUID.test(id)) return null;
  const [o] = await db().select({ fp: schema.adsObjects.fingerprint, removed: schema.adsObjects.removedAt }).from(schema.adsObjects).where(eq(schema.adsObjects.id, id));
  return o && !o.removed ? o.fp ?? null : null;
}
const run: KindSpec["run"] = async (a) => { const { executeApproval } = await import("./executor"); await executeApproval(a); };
const base = { group: "Реклама: изменения в кабинетах", version: objectVersion, run } as const;

export const ADS_KINDS: Record<string, KindSpec> = {
  "ads.pause": { ...base, label: "Пауза в рекламе", primary: "Поставить на паузу", telegramButtons: true },
  "ads.resume": { ...base, label: "Включить рекламу", primary: "Включить" },
  "ads.budget": { ...base, label: "Бюджет рекламы", primary: "Изменить бюджет", editable: [] },
  "ads.negative": { ...base, label: "Минус-слово", primary: "Добавить минус-слово" },
  "ads.keyword": { ...base, label: "Пауза ключевого слова", primary: "Поставить на паузу" },
  "ads.revert": { ...base, label: "Вернуть как было", primary: "Вернуть" },
};
