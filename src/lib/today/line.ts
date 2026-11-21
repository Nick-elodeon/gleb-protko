/**
 * `ownerLine()` (П4) → модель строки-итога для `<OwnerLine>` (П1): четыре числа, у каждого период и источник.
 * Права внутри `ownerLine`: нет `finance.read` — денег нет, нет `ads.read` — рекламы нет (число не считается вовсе).
 * «Получено» без оценки Altegio: оценка отдельной строкой рядом.
 */
import type { OwnerLine as OwnerLineData, Num } from "@/lib/numbers";
import { count, eurC, numCaption, costReasonText, noSourceHint, noSourceHref } from "@/lib/numbers";
import { numLabelNow } from "@/lib/numbers/labels";

import { leadsPhrase } from "@/lib/numbers/phrases";
import type { NumModel } from "@/components/ui/num";
import type { OwnerLineModel } from "@/components/ui/owner-line";
import { t } from "@/i18n";

const leadsWord = (n: number | null) => (n == null ? count(n) : t("today.line.zayavka", { n: count(n), n2: n }));
/** «2 клиента должны»: from OwedFull when it has the phrase; plain Owed carries no client count. */
const clientsNoun = (o: object): string | undefined => ("phrase" in o && typeof (o as { phrase: unknown }).phrase === "string" ? (o as { phrase: string }).phrase : undefined);
const STALE_HOURS = 26;
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

function fresh(n: Num, now: Date): Pick<NumModel, "freshness" | "freshLabel"> {
  if (!n.asOf) return {};
  const age = (now.getTime() - Date.parse(`${n.asOf}T23:59:59Z`)) / 3_600_000;
  return age > STALE_HOURS ? { freshness: "stale", freshLabel: t("today.line.dannyeOt", { asOf: dm(n.asOf) }) } : {};
}

const model = (n: Num, label: string, value: string, extraSource?: string, now?: Date): NumModel => ({
  label, value, period: n.period.label, source: [n.source, extraSource].filter(Boolean).join("; "), ...(now ? fresh(n, now) : {}),
});

export function lineItems(d: OwnerLineData, now: Date): NumModel[] {
  const out: NumModel[] = [];
  if (d.received && d.received.value != null) {
    out.push(model(d.received, numLabelNow("received"), eurC(d.received.value), d.altegioEstimate?.value ? t("today.line.ocenkaVizitovPolarBez", { value: eurC(d.altegioEstimate.value) }) : undefined));
  } else if (d.received?.noSource) {
    // no source of revenue at all: «нет данных» and what to do, never «0 €» (03-spec §5: no invented numbers)
    const biz = d.received.scope.split("+").filter((b): b is "polar" | "homestory" => b === "polar" || b === "homestory");
    out.push({ ...model(d.received, numLabelNow("received"), t("numbers.revenue.noSource")), hint: noSourceHint(biz), link: { href: noSourceHref(biz), label: (biz.includes("polar") ? t("numbers.revenue.noSourceLink") : t("numbers.revenue.noSourceLinkHs")) } });
  }
  if (d.owed && d.owed.value != null) {
    out.push({ ...model(d.owed, numLabelNow("owed"), eurC(d.owed.value), clientsNoun(d.owed)), tipId: "num.owed", ...(d.owed.lateCents > 0 ? { note: t("today.line.prosrocheno", { lateCents: eurC(d.owed.lateCents) }) } : {}) });
  }
  if (d.leads && d.leads.value != null) {
    const wait = d.leads.unanswered ?? 0;
    out.push(model(d.leads, numLabelNow("newLeads"), wait > 0 ? t("today.line.bezOtveta", { value: leadsPhrase(d.leads.value), wait }) : leadsPhrase(d.leads.value)));
  }
  if (d.ads && d.ads.spend.value != null) {
    const cost = d.ads.cost.value != null ? t("today.line.cenaZayavki", { value: eurC(d.ads.cost.value) }) : costReasonText(d.ads.cost) ?? undefined;
    out.push(model(d.ads.spend, t("common.common.reklama"), `${eurC(d.ads.spend.value)} → ${leadsWord(d.ads.leads.value)}`, [d.ads.leads.value != null ? t("today.line.zayavkiSReklamyV") : "", cost].filter(Boolean).join("; "), now));
  }
  if (d.profit && d.profit.value != null) {
    out.push(model(d.profit, t("today.line.pribyl"), eurC(d.profit.value), d.profit.label ?? undefined));
  } else if (d.profit?.noRevenue) {
    out.push({ ...model(d.profit, t("today.line.pribyl"), "—"), hint: t("numbers.profit.noRevenue") });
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
