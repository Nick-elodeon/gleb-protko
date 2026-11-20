/**
 * «Итог» рекламы (03-spec §10.2 П7): одна фраза-вердикт и строка «потрачено → заявки с рекламы» из `Num` слоя `lib/numbers`.
 * Чистые функции: без базы и часов. Заявки здесь = сделки в CRM с меткой рекламы; счёт кабинетов Meta и Google в вердикт не входит и не складывается.
 */
import type { NumModel } from "@/components/ui/num";
import type { AdsHeadline } from "@/lib/numbers";
import { MIN_LEADS_FOR_COST, costReasonText, eurC, type Num } from "@/lib/numbers";

export type Verdict = { tone: "ok" | "warn" | "neutral"; text: string };

const ruPlural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const leadsWord = (n: number) => `${n} ${ruPlural(n, "заявка", "заявки", "заявок")}`;

/** Фраза-вердикт. `targetCents` — цель по цене заявки (только когда экран про один бизнес: у бизнесов цели разные). */
export function adsVerdict(h: Pick<AdsHeadline, "spend" | "leads" | "cost">, opts: { targetCents?: number | null } = {}): Verdict {
  const period = h.spend.period.label;
  const spend = h.spend.value ?? 0, leads = h.leads.value ?? 0;
  if (spend <= 0) return { tone: "neutral", text: `За ${period} реклама ничего не потратила: данных нет.` };
  const head = `За ${period} потрачено ${eurC(spend)}`;
  if (leads === 0) return { tone: "warn", text: `${head}, заявок с рекламы в CRM нет. Проверьте, доходят ли заявки до CRM.` };
  if (h.cost.value == null) return { tone: "neutral", text: `${head}, пришло ${leadsWord(leads)}. Цену заявки назовём от ${MIN_LEADS_FOR_COST} заявок.` };
  const cost = h.cost.value;
  const t = opts.targetCents ?? null;
  if (t && cost > t) return { tone: "warn", text: `${head}, ${leadsWord(leads)} по ${eurC(cost)}: дороже цели ${eurC(t)}.` };
  if (t) return { tone: "ok", text: `${head}, ${leadsWord(leads)} по ${eurC(cost)}: в пределах цели ${eurC(t)}.` };
  return { tone: "neutral", text: `${head}, ${leadsWord(leads)} по ${eurC(cost)}.` };
}

const STALE_HOURS = 26;
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
/** «данные от 18.11», когда последний день данных старше 26 часов. */
export function staleLabel(asOf: string | undefined, now: Date): string | null {
  if (!asOf) return null;
  const age = (now.getTime() - Date.parse(`${asOf}T23:59:59Z`)) / 3_600_000;
  return age > STALE_HOURS ? `данные от ${dm(asOf)}` : null;
}

export type HeadlineCell = { n: NumModel; note: string | null };

/** Три ячейки строки: потрачено → заявки с рекламы → цена заявки (или причина, почему цены нет). Период и источник у каждой. */
export function headlineCells(h: AdsHeadline, now: Date): HeadlineCell[] {
  const cell = (label: string, n: Num, value: string, note: string | null = null): HeadlineCell => {
    const stale = staleLabel(n.asOf, now);
    return { n: { label, value, period: n.period.label, source: n.source, ...(stale ? { freshness: "stale" as const, freshLabel: stale } : {}) }, note };
  };
  return [
    cell("Потрачено на рекламу", h.spend, eurC(h.spend.value)),
    cell("Заявки с рекламы", h.leads, h.leads.value == null ? "—" : String(h.leads.value)),
    cell("Цена заявки", h.cost, h.cost.value == null ? "—" : eurC(h.cost.value), costReasonText(h.cost)),
  ];
}
