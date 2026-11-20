import type { MetaScreen } from "@/lib/ads/meta-view";
import { dec, delta, eur, eur1, num, pct } from "./fmt";

function Tile({ label, value, sub, d, muted }: { label: string; value: string; sub?: string; d?: string | null; muted?: string }) {
  return (
    <div className="card p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-0.5 text-xl font-bold leading-tight">{value}{d && <span className="ml-1.5 align-middle text-xs font-semibold text-muted">{d}</span>}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
      {muted && <p className="mt-0.5 text-xs text-muted">{muted}</p>}
    </div>
  );
}

/**
 * KPI tiles (B.1 item 3). Three numbers side by side for results (1.4a): what Meta says (grey, a model), what the CRM confirms
 * (big), and how much cannot be linked. Records, payments and return arrive with the end-to-end link (M6); the tile says so.
 */
export function KpiTiles({ data }: { data: MetaScreen }) {
  const { totals: t, prev, access, crm, frequency } = data;
  const m = access.money;
  const cplMeta = t.leads > 0 ? Math.round(t.spendCents / t.leads) : null;
  const cplCrm = crm.total > 0 ? Math.round(t.spendCents / crm.total) : null;
  const ctr = t.impressions > 0 ? t.clicks / t.impressions : null;
  const cpm = t.impressions > 0 ? Math.round((t.spendCents / t.impressions) * 1000) : null;
  const pCpm = prev && prev.impressions > 0 ? (prev.spendCents / prev.impressions) * 1000 : null;
  const unl = crm.total > 0 ? crm.unlinked / crm.total : null;
  return (
    <section aria-label="Итоги периода" className="mb-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {m && <Tile label="Потрачено" value={eur(t.spendCents)} d={prev ? delta(t.spendCents, prev.spendCents) : null} />}
        {m && <Tile label="Заявки, подтверждённые в CRM" value={num(crm.total)} sub={`Meta насчитала ${num(t.leads)} (её оценка)`} d={null} />}
        {m && <Tile label="Цена заявки (CRM)" value={cplCrm != null ? eur1(cplCrm) : "—"} sub={cplMeta != null ? `по Meta: ${eur1(cplMeta)}` : "по Meta: —"} />}
        {m && <Tile label="Не удалось привязать" value={unl != null ? pct(unl, 0) : "—"} sub={crm.unlinked ? `${num(crm.unlinked)} заявок без кампании` : "пока считаем по полям сделки"} />}
        <Tile label="Сколько раз показали" value={num(t.impressions)} d={prev ? delta(t.impressions, prev.impressions) : null} />
        <Tile label="Кликабельность" value={pct(ctr, 2)} sub="из 100 показов — столько кликов" d={prev && prev.impressions > 0 && ctr != null ? delta(ctr, prev.clicks / prev.impressions) : null} />
        {m && <Tile label="Цена тысячи показов" value={cpm != null ? eur1(cpm) : "—"} d={cpm != null ? delta(cpm, pCpm) : null} />}
        <Tile label="Повторов на человека" value={dec(frequency)} sub="больше 3 — людям надоело, стоит сменить объявление" />
      </div>
      {m && <p className="mt-2 text-xs text-muted">Числа Meta — её оценка, с заявками из CRM не складываются. Записи и оплаты появятся после настройки сквозной аналитики.</p>}
      {m && t.leads > 0 && crm.total === 0 && <p className="mt-1 text-xs text-warn-text">Заявки из рекламы в CRM не найдены: укажите название кампании в сделке или подключите лид-формы.</p>}
    </section>
  );
}
