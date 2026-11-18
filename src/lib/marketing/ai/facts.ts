/**
 * Факт-листы для ИИ (M3-5 / M3-12). A card's facts are ONLY the facts of its own object (critic P1-15: «6 € кампании B» cannot appear
 * in a text about A). Derived numbers (percent of the target, change in percent) are computed here and given ids, so the model never
 * calculates. Ids are short and stable (`f1`, `f2`, …) — the model refers to them, the server substitutes them (render.ts).
 */
import type { MarketingCard } from "@/lib/db/schema";
import type { Fact } from "./render";

export function cardFacts(card: Pick<MarketingCard, "objectExternalId" | "objectName" | "evidence" | "moneyEffectLowCents" | "moneyEffectHighCents">): Fact[] {
  const out: Fact[] = [];
  let n = 0;
  const push = (label: string, value: number | string, unit: Fact["unit"]) => out.push({ id: `f${++n}`, label, value, unit, objectId: card.objectExternalId || null });
  for (const f of card.evidence.facts) {
    const unit: Fact["unit"] = f.unit === "cents" ? "cents" : f.unit === "pct" ? "pct" : f.unit === "ratio" ? "ratio" : f.unit === "text" ? "text" : "count";
    push(f.label, f.value, unit);
  }
  const by = (k: string) => card.evidence.facts.find((f) => f.key === k);
  const num = (k: string) => { const v = by(k)?.value; return typeof v === "number" ? v : null; };
  const cpl = num("cpl"), target = num("target"), spend = num("spend");
  if (cpl != null && target) push("Цена заявки к цели, %", Math.round((cpl / target) * 100), "pct");
  if (spend != null && target && num("leads") === 0) push("Потрачено целевых цен заявки", Math.round((spend / target) * 10) / 10, "ratio");
  const now = num("ctr"), peak = num("ctr_peak");
  if (now != null && peak) push("Падение кликабельности от пика, %", Math.round(((peak - now) / peak) * 100), "pct");
  if (card.moneyEffectLowCents != null && card.moneyEffectHighCents != null) {
    push("Эффект в месяц, от", card.moneyEffectLowCents, "cents");
    push("Эффект в месяц, до", card.moneyEffectHighCents, "cents");
  }
  push("Период с", card.evidence.window.from, "date");
  push("Период по", card.evidence.window.to, "date");
  return out;
}

/** Change in percent, computed by code (never by the model). */
export const pctChange = (now: number, before: number): number | null => (before ? Math.round(((now - before) / before) * 1000) / 10 : null);
