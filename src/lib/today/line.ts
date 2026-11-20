/**
 * `ownerLine()` (П4) → модель строки-итога для `<OwnerLine>` (П1): четыре числа, у каждого период и источник.
 * Права внутри `ownerLine`: нет `finance.read` — денег нет, нет `ads.read` — рекламы нет (число не считается вовсе).
 * «Получено» без оценки Altegio: оценка отдельной строкой рядом.
 */
import type { OwnerLine as OwnerLineData, Num } from "@/lib/numbers";
import { count, eurC, numCaption, NUM_LABELS, costReasonText } from "@/lib/numbers";
import { plural } from "@/lib/activity/format";
import { leadsPhrase } from "@/lib/numbers/phrases";
import type { NumModel } from "@/components/ui/num";
import type { OwnerLineModel } from "@/components/ui/owner-line";

const leadsWord = (n: number | null) => (n == null ? count(n) : `${count(n)} ${plural(n, "заявка", "заявки", "заявок")}`);
/** «2 клиента должны»: from OwedFull when it has the phrase; plain Owed carries no client count. */
const clientsNoun = (o: object): string | undefined => ("phrase" in o && typeof (o as { phrase: unknown }).phrase === "string" ? (o as { phrase: string }).phrase : undefined);
const STALE_HOURS = 26;
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

function fresh(n: Num, now: Date): Pick<NumModel, "freshness" | "freshLabel"> {
  if (!n.asOf) return {};
  const age = (now.getTime() - Date.parse(`${n.asOf}T23:59:59Z`)) / 3_600_000;
  return age > STALE_HOURS ? { freshness: "stale", freshLabel: `данные от ${dm(n.asOf)}` } : {};
}

const model = (n: Num, label: string, value: string, extraSource?: string, now?: Date): NumModel => ({
  label, value, period: n.period.label, source: [n.source, extraSource].filter(Boolean).join("; "), ...(now ? fresh(n, now) : {}),
});

export function lineItems(d: OwnerLineData, now: Date): NumModel[] {
  const out: NumModel[] = [];
  if (d.received && d.received.value != null) {
    out.push(model(d.received, NUM_LABELS.received.ru, eurC(d.received.value), d.altegioEstimate?.value ? `оценка визитов Polar без оплаты: ${eurC(d.altegioEstimate.value)}, в «Получено» не входит` : undefined));
  }
  if (d.owed && d.owed.value != null) {
    out.push({ ...model(d.owed, NUM_LABELS.owed.ru, eurC(d.owed.value), clientsNoun(d.owed)), tipId: "num.owed", ...(d.owed.lateCents > 0 ? { note: `просрочено ${eurC(d.owed.lateCents)}` } : {}) });
  }
  if (d.leads && d.leads.value != null) {
    const wait = d.leads.unanswered ?? 0;
    out.push(model(d.leads, NUM_LABELS.newLeads.ru, wait > 0 ? `${leadsPhrase(d.leads.value)} (${wait} без ответа)` : leadsPhrase(d.leads.value)));
  }
  if (d.ads && d.ads.spend.value != null) {
    const cost = d.ads.cost.value != null ? `цена заявки ${eurC(d.ads.cost.value)}` : costReasonText(d.ads.cost) ?? undefined;
    out.push(model(d.ads.spend, "Реклама", `${eurC(d.ads.spend.value)} → ${leadsWord(d.ads.leads.value)}`, [d.ads.leads.value != null ? "→ заявки с рекламы в CRM" : "", cost].filter(Boolean).join("; "), now));
  }
  if (d.profit && d.profit.value != null) {
    out.push(model(d.profit, "Прибыль ≈", eurC(d.profit.value), d.profit.label ?? undefined));
  }
  return out;
}

export function lineModel(total: OwnerLineData, now: Date, byBiz?: { biz: "polar" | "homestory"; name: string; data: OwnerLineData }[]): OwnerLineModel {
  return {
    items: lineItems(total, now),
    ...(byBiz?.length ? { breakdown: byBiz.map((b) => ({ biz: b.biz, name: b.name, items: lineItems(b.data, now) })) } : {}),
  };
}

export { numCaption };
