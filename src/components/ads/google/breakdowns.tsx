import clsx from "clsx";
import type { Breakdowns, SliceRow } from "@/lib/ads/google-overview";
import { DEVICE_RU, DOW_RU } from "@/lib/ads/google-overview";
import { BIZ_LABEL } from "./labels";
import type { Business } from "@/lib/db/schema";
import { dec, eur, eur1, num, pct } from "../meta/fmt";

/** A table with a bar of spend share in each row and the price of a Google conversion (red when 1.5× the average or more). */
function SliceTable({ title, rows, label, money, note }: { title: string; rows: SliceRow[]; label: (v: string) => string; money: boolean; note?: string }) {
  const spend = rows.reduce((a, r) => a + r.spendCents, 0), conv = rows.reduce((a, r) => a + r.conversions, 0);
  const avg = conv > 0 ? spend / conv : null;
  const maxClicks = Math.max(1, ...rows.map((r) => r.clicks));
  return (
    <section aria-label={title} className="card mb-4 overflow-x-auto">
      <h3 className="px-3 pt-3 text-sm font-semibold">{title}</h3>
      <table className="w-full min-w-[560px] text-sm">
        <thead><tr className="text-left text-xs text-muted">
          <th className="px-3 py-1.5">{" "}</th><th className="px-2 py-1.5">Клики</th>{money && <th className="px-2 py-1.5 text-right">Расход</th>}
          <th className="px-2 py-1.5 text-right">Кликаб.</th><th className="px-2 py-1.5 text-right">Конв.</th>{money && <th className="px-3 py-1.5 text-right">Цена конв.</th>}
        </tr></thead>
        <tbody>{rows.map((r) => {
          const cpa = r.conversions > 0 ? r.spendCents / r.conversions : null;
          const bad = money && avg != null && ((cpa != null && cpa >= avg * 1.5) || (cpa == null && r.spendCents >= avg));
          return (
            <tr key={r.value} className="border-t border-line/60">
              <td className="whitespace-nowrap px-3 py-1.5 font-semibold">{label(r.value)}{r.days != null ? <span className="ml-1 text-xs font-normal text-muted">({r.days} дн.)</span> : null}</td>
              <td className="px-2 py-1.5"><div className="flex items-center gap-2"><div className="h-2 rounded bg-primary/60" style={{ width: `${Math.round((r.clicks / maxClicks) * 120)}px` }} aria-hidden /><span className="num text-xs">{num(r.clicks)}</span></div></td>
              {money && <td className="num px-2 py-1.5 text-right">{eur(r.spendCents)}</td>}
              <td className="num px-2 py-1.5 text-right">{pct(r.impressions > 0 ? r.clicks / r.impressions : null, 1)}</td>
              <td className="num px-2 py-1.5 text-right">{dec(r.conversions, r.conversions % 1 ? 1 : 0)}</td>
              {money && <td className={clsx("num px-3 py-1.5 text-right", bad && "font-semibold text-bad-text")}>{cpa != null ? eur1(Math.round(cpa)) : "—"}</td>}
            </tr>
          );
        })}</tbody>
      </table>
      <p className="px-3 pb-3 pt-1 text-xs text-muted">{note ?? ""}{money && avg != null ? ` Средняя цена конверсии: ${eur1(Math.round(avg))}; красное — в 1,5 раза дороже или без конверсий.` : ""}</p>
    </section>
  );
}

function Heat({ b }: { b: Breakdowns }) {
  if (!b.heat.length) return null;
  const cell = new Map(b.heat.map((h) => [`${h.dow}:${h.hour}`, h]));
  const max = Math.max(1, ...b.heat.map((h) => h.clicks));
  return (
    <section aria-label="Клики по часам и дням" className="card mb-4 p-3">
      <h3 className="text-sm font-semibold">Клики: час × день недели</h3>
      <div className="mt-2 overflow-x-auto">
        <table className="border-separate border-spacing-0.5 text-xs" aria-label="Тепловая карта кликов">
          <thead><tr><th />{Array.from({ length: 24 }, (_, h) => <th key={h} className="px-0.5 font-normal text-muted">{h}</th>)}</tr></thead>
          <tbody>{[1, 2, 3, 4, 5, 6, 7].map((d) => <tr key={d}><th className="pr-1 text-right font-normal text-muted">{DOW_RU[String(d)]}</th>{Array.from({ length: 24 }, (_, h) => {
            const c = cell.get(`${d}:${h}`);
            const a = c ? c.clicks / max : 0;
            return <td key={h} title={c ? `${DOW_RU[String(d)]} ${h}:00 · ${c.clicks} кл. · ${dec(c.conversions, 0)} конв.` : "нет данных"} className="h-5 w-5 min-w-5 rounded-sm bg-stone-2" style={c ? { backgroundColor: `rgb(var(--brand) / ${(0.12 + a * 0.88).toFixed(2)})` } : undefined} />;
          })}</tr>)}</tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted">Темнее — больше кликов. Часы — по времени кабинета.</p>
    </section>
  );
}

export function BreakdownsView({ biz, b, money, showTitle }: { biz: Business; b: Breakdowns; money: boolean; showTitle: boolean }) {
  return (
    <section aria-label={`Разрезы: ${BIZ_LABEL[biz]}`} className="mb-8" data-biz={biz}>
      {showTitle && <h2 className="mb-2 text-lg font-bold">{BIZ_LABEL[biz]}</h2>}
      <SliceTable title="Дни недели" rows={b.dow} label={(v) => DOW_RU[v] ?? v} money={money} note="Сумма за все такие дни периода, в скобках — сколько их было." />
      {b.hasScriptBreakdowns ? <>
        {b.device.length > 0 && <SliceTable title="Устройства" rows={b.device} label={(v) => DEVICE_RU[v] ?? v} money={money} />}
        {b.hour.length > 0 && <SliceTable title="Часы суток" rows={b.hour} label={(v) => `${v}:00`} money={money} note="По времени кабинета." />}
        <Heat b={b} />
      </> : (
        <p className="mb-4 rounded-xl border border-line px-3 py-2.5 text-sm text-muted">Разрезов по часам и устройствам пока нет: их пришлёт новая версия скрипта Google Ads.</p>
      )}
    </section>
  );
}
