import type { GoogleScreen } from "@/lib/ads/google-view";
import { delta, dec, eur, eur1, num, pct } from "../meta/fmt";

function Tile({ label, value, sub, d }: { label: string; value: string; sub?: string; d?: string | null }) {
  return (
    <div className="card p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-0.5 text-xl font-bold leading-tight">{value}{d && <span className="ml-1.5 align-middle text-xs font-semibold text-muted">{d}</span>}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </div>
  );
}

/** Item 3. CRM leads are the big number; Google conversions are справочно (a model of the platform), never added to the CRM count. */
export function GoogleKpi({ data }: { data: GoogleScreen }) {
  const { totals: t, prev, access, extra: x, crmTotal } = data;
  const m = access.money;
  const ctr = t.impressions > 0 ? t.clicks / t.impressions : null;
  const cpc = t.clicks > 0 ? Math.round(t.spendCents / t.clicks) : null;
  const cplCrm = crmTotal > 0 ? Math.round(t.spendCents / crmTotal) : null;
  return (
    <section aria-label="Итоги периода" className="mb-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {m && <Tile label="Расход" value={eur(t.spendCents)} d={prev ? delta(t.spendCents, prev.spendCents) : null} />}
        <Tile label="Клики" value={num(t.clicks)} d={prev ? delta(t.clicks, prev.clicks) : null} />
        <Tile label="Кликабельность" value={pct(ctr, 2)} sub="клики / показы" d={prev && prev.impressions > 0 && ctr != null ? delta(ctr, prev.clicks / prev.impressions) : null} />
        {m && <Tile label="Цена клика" value={cpc != null ? eur1(cpc) : "—"} sub="средняя" />}
        {m && <Tile label="Заявки (CRM)" value={num(crmTotal)} sub="по названию кампании в сделке" />}
        {m && <Tile label="Цена заявки (CRM)" value={cplCrm != null ? eur1(cplCrm) : "—"} />}
        <Tile label="Результаты по данным Google" value={x.conversions > 0 ? dec(x.conversions, 0) : "0"} sub="справочно, не заявки CRM" />
        <Tile label="Как часто вас показывали" value={pct(x.searchIs, 0)} sub="от всех возможных показов в поиске" />
        <Tile label="Не показали: не хватило бюджета" value={pct(x.budgetLostIs, 0)} sub="доля показов" />
        <Tile label="Не показали: объявление слабее соседей" value={pct(x.rankLostIs, 0)} sub="ставка и качество" />
        <Tile label="Подозрительные клики" value={num(x.invalidClicks)} sub={x.invalidShare != null ? `${pct(x.invalidShare, 1)} от кликов` : "Google их не засчитывает"} />
      </div>
      {m && <p className="mt-2 text-xs text-muted">Заявки CRM ищутся по названию кампании в сделке (метка gclid и автопометка улучшат связь). Результаты Google с заявками не складываются.</p>}
    </section>
  );
}
