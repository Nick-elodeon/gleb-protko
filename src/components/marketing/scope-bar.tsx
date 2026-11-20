import clsx from "clsx";
import { PERIOD_KEYS, PERIOD_LABEL, paramsQuery, type MarketingParams } from "@/lib/marketing/period";
import { FilterChips } from "@/components/ui/filter-chips";

/**
 * Period, comparison and source of the numbers (12-ux-screens §1.3). Links only: the URL is the state, defaults stay out of it.
 * `part`: `all` (before `ui.owner_v2`), `period` (v2: only the period chips on top) and `extras` (v2: comparison and source, inside «Подробнее»).
 */
export function MarketingScopeBar({ biz, params, path = "", part = "all" }: { biz: string; params: MarketingParams; path?: string; part?: "all" | "period" | "extras" }) {
  const href = (v: Partial<MarketingParams>) => `${path}${paramsQuery(biz, { ...params, ...v })}` || ".";
  const seg = (label: string, to: Partial<MarketingParams>, on: boolean) => (
    <a key={label} href={href(to)} aria-current={on ? "true" : undefined} className={clsx("min-h-9 shrink-0 rounded-full border px-3 py-1.5 text-sm", on ? "border-primary bg-primary/10 font-semibold text-primary" : "border-line text-ink-2 hover:border-primary/50")}>{label}</a>
  );
  if (part !== "all") {
    const periodChips = <FilterChips label="Период" value={params.p} options={PERIOD_KEYS.map((k) => ({ value: k, label: PERIOD_LABEL[k] }))} hrefFor={(v) => href({ p: v as MarketingParams["p"] })} />;
    if (part === "period") return <div className="mb-4">{periodChips}</div>;
    return (
      <div className="space-y-3" role="group" aria-label="Сравнение и источник заявок">
        <FilterChips label="Сравнение" value={params.cmp} options={[{ value: "prev", label: "С прошлым периодом" }, { value: "off", label: "Без сравнения" }]} hrefFor={(v) => href({ cmp: v as MarketingParams["cmp"] })} />
        <FilterChips label="Откуда берём заявки" value={params.src} options={[{ value: "crm", label: "Заявки из CRM" }, { value: "acct", label: "Обращения по данным Meta" }]} hrefFor={(v) => href({ src: v as MarketingParams["src"] })} />
      </div>
    );
  }
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label="Период и сравнение">
      <div className="flex gap-1.5 overflow-x-auto">{PERIOD_KEYS.map((k) => seg(PERIOD_LABEL[k], { p: k }, params.p === k))}</div>
      <div className="flex gap-1.5">{seg("С прошлым периодом", { cmp: "prev" }, params.cmp === "prev")}{seg("Без сравнения", { cmp: "off" }, params.cmp === "off")}</div>
      <div className="flex gap-1.5" aria-label="Откуда берём заявки">{seg("Заявки из CRM", { src: "crm" }, params.src === "crm")}{seg("По данным Meta", { src: "acct" }, params.src === "acct")}</div>
    </div>
  );
}
