import clsx from "clsx";
import type { Segments } from "@/lib/ads/google-view";
import { DOW, DOW_ORDER, eur, eur1, num } from "../meta/fmt";

const DEVICE: Record<string, string> = { MOBILE: "Телефон", DESKTOP: "Компьютер", TABLET: "Планшет", CONNECTED_TV: "ТВ", OTHER: "Другое", UNKNOWN: "Не определено" };

function Table({ title, rows, label, money }: { title: string; rows: Segments["device"]; label: (v: string) => string; money: boolean }) {
  if (!rows.length) return null;
  return (
    <div className="card mb-4 overflow-x-auto">
      <h3 className="px-3 pt-3 text-sm font-semibold">{title}</h3>
      <table className="w-full min-w-[320px] text-sm"><thead><tr className="text-left text-xs text-muted"><th className="px-3 py-1.5">Сегмент</th>{money && <th className="px-2 py-1.5 text-right">Расход</th>}<th className="px-2 py-1.5 text-right">Клики</th><th className="px-3 py-1.5 text-right">Конв. Google</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.value} className="border-t border-line/60"><td className="px-3 py-1.5">{label(r.value)}</td>{money && <td className="num px-2 py-1.5 text-right">{eur(r.spendCents)}</td>}<td className="num px-2 py-1.5 text-right">{num(r.clicks)}</td><td className="num px-3 py-1.5 text-right">{num(r.conversions)}</td></tr>)}</tbody></table>
    </div>
  );
}

/** Item 8: device, geo and the hour × weekday heat map by cost per Google conversion (G11 needs 4 weeks of it). */
export function GoogleSegments({ s, money }: { s: Segments; money: boolean }) {
  const cell = new Map(s.heat.map((h) => [`${h.dow}:${h.hour}`, h]));
  const totalSpend = s.heat.reduce((a, h) => a + h.spendCents, 0), totalConv = s.heat.reduce((a, h) => a + h.conversions, 0);
  const avg = totalConv > 0 ? totalSpend / totalConv : null;
  const tone = (h: Segments["heat"][number] | undefined) => {
    if (!h || h.clicks < 5) return "bg-stone-2";
    if (h.conversions === 0) return h.spendCents > 0 && avg ? "bg-bad/30" : "bg-stone-3";
    if (!avg) return "bg-stone-3";
    const r = h.spendCents / h.conversions / avg;
    return r > 2 ? "bg-bad/40" : r > 1.2 ? "bg-warn/40" : "bg-ok/40";
  };
  return (
    <section aria-label="Сегменты" className="mb-6">
      <Table title="Устройства" rows={s.device} label={(v) => DEVICE[v] ?? v} money={money} />
      <Table title="Регионы (код Google)" rows={s.geo} label={(v) => v} money={money} />
      <div className="card mb-3 p-3">
        <h3 className="text-sm font-semibold">Час × день недели: цена конверсии Google</h3>
        {s.heat.length === 0 ? <p className="mt-2 text-sm text-muted">Данных по часам пока нет: они появятся после ночного синка.</p> : (
          <>
            <div className="mt-2 overflow-x-auto">
              <table className="border-separate border-spacing-0.5 text-[10px]" aria-label="Тепловая карта по часам">
                <thead><tr><th />{Array.from({ length: 24 }, (_, h) => <th key={h} className="px-0.5 font-normal text-muted">{h}</th>)}</tr></thead>
                <tbody>{DOW_ORDER.map((d) => <tr key={d}><th className="pr-1 text-right font-normal text-muted">{DOW[d]}</th>{Array.from({ length: 24 }, (_, h) => { const c = cell.get(`${d}:${h}`); return <td key={h} title={c ? `${DOW[d]} ${h}:00 · ${eur(c.spendCents)} · ${c.clicks} кл. · ${c.conversions} конв.` : "нет данных"} className={clsx("h-5 w-5 min-w-5 rounded-sm", tone(c))} />; })}</tr>)}</tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted">Красный: конверсия дороже средней в два раза и больше или 0 конверсий при расходе. Серый: мало кликов. Конверсии Google справочные: проверьте часы по CRM.{avg != null && money ? ` Средняя цена конверсии: ${eur1(Math.round(avg))}.` : ""}</p>
            {s.weeks < 4 && <p className="mt-1 text-xs text-warn">Данных по часам {s.weeks} нед. из 4 нужных: расписание показов пока не предлагаем.</p>}
          </>
        )}
      </div>
    </section>
  );
}
