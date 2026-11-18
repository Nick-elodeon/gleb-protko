import clsx from "clsx";
import { PERIOD_KEYS, PERIOD_LABEL, paramsQuery, type MarketingParams } from "@/lib/marketing/period";

/** Period, comparison and source of the numbers (12-ux-screens §1.3). Links only: the URL is the state, defaults stay out of it. */
export function MarketingScopeBar({ biz, params, path = "" }: { biz: string; params: MarketingParams; path?: string }) {
  const href = (v: Partial<MarketingParams>) => `${path}${paramsQuery(biz, { ...params, ...v })}` || ".";
  const seg = (label: string, to: Partial<MarketingParams>, on: boolean) => (
    <a key={label} href={href(to)} aria-current={on ? "true" : undefined} className={clsx("min-h-9 shrink-0 rounded-full border px-3 py-1.5 text-sm", on ? "border-primary bg-primary/10 font-semibold text-primary" : "border-line text-ink-2 hover:border-primary/50")}>{label}</a>
  );
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label="Период и сравнение">
      <div className="flex gap-1.5 overflow-x-auto">{PERIOD_KEYS.map((k) => seg(PERIOD_LABEL[k], { p: k }, params.p === k))}</div>
      <div className="flex gap-1.5">{seg("С прошлым периодом", { cmp: "prev" }, params.cmp === "prev")}{seg("Без сравнения", { cmp: "off" }, params.cmp === "off")}</div>
      <div className="flex gap-1.5" title="Откуда берём заявки">{seg("Заявки из CRM", { src: "crm" }, params.src === "crm")}{seg("По отчёту платформы", { src: "acct" }, params.src === "acct")}</div>
    </div>
  );
}
