import { InfoTip } from "@/components/ui/info-tip";
import { eurC, numCaption, noSourceHint, type BizResult, type MonthResult } from "@/lib/numbers";
import { t as tl } from "@/i18n";

/**
 * «Итог месяца» (main of «Деньги», 03-spec §5.3): «Заработали ≈ X» big, Polar | HomeStory side by side, ONE sentence. Every row says what it is and for
 * which days; the assumption about VAT on ads sits right under the number it changes. Server component: no state.
 */
function Row({ label, value, note, strong, tip }: { label: string; value: string; note?: string; strong?: boolean; tip?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-t border-line py-2 first:border-0">
      <dt className={strong ? "text-body font-semibold" : "text-small text-muted"}>{label}{tip && <InfoTip id={tip} />}</dt>
      <dd className="text-right"><span className={"num " + (strong ? "text-title font-bold" : "text-body font-semibold")}>{value}</span>{note && <span className="block text-small text-muted">{note}</span>}</dd>
    </div>
  );
}

function BizCard({ b }: { b: BizResult }) {
  const p = b.profit;
  const net = p.revenueCents;
  const rec = b.received.value ?? 0;
  const adsWhere = p.adsSource === "bill" ? "по счёту платформы" : p.adsSource === "mixed" ? "кабинеты и счета платформ" : "кабинеты Meta и Google";
  return (
    <section className="card p-4" data-biz={b.business} aria-label={b.name}>
      <h3 className="text-h font-semibold">{b.name}</h3>
      <p className="text-small text-muted">{numCaption(b.received)}</p>
      <dl className="mt-2">
        <Row label={tl("numbers.label.received.name")} value={b.received.noSource ? tl("numbers.revenue.noSource") : eurC(rec)} note={b.received.noSource ? noSourceHint([b.business]) : rec === net ? undefined : `без НДС ${eurC(net)}`} />
        {b.altegio && <Row label="Визиты без внесённой оплаты" value={eurC(b.altegio.value)} note="оценка по прайсу записи, в «Получено» не входит" />}
        <Row label="Расходы" value={eurC(p.expensesCents)} note="без НДС, вместе с рекламой" />
        <Row label="в том числе реклама" value={eurC(p.adsCents)} note={p.adsCents > 0 ? `${adsWhere}${p.adsVatCents > 0 ? `, с НДС ${eurC(p.adsVatCents)}` : ""}` : "рекламных расходов нет"} />
        <Row strong label={tl("today.line.pribyl")} value={eurC(p.value)} note={p.noRevenue ? tl("numbers.profit.noRevenue") : p.label ?? undefined} tip="num.profit" />
        <Row label={tl("numbers.label.owed.name")} value={eurC(b.owed.value)} note={`${b.owed.phrase} · ${b.owed.period.label}`} tip="num.owed" />
      </dl>
    </section>
  );
}

export function MonthResultView({ r, monthTitle }: { r: MonthResult; monthTitle: string }) {
  const t = r.total;
  const total = t.value ?? 0;
  return (
    <section aria-label={`Итог месяца: ${monthTitle}`} className="space-y-3" data-month-result>
      <div className="card p-4 sm:p-5">
        <div className="text-small text-muted">Заработали за {monthTitle}<InfoTip id="num.profit" /></div>
        <div className="num mt-1 text-display font-bold" data-profit-total>{t.noRevenue ? "—" : `≈ ${eurC(total)}`}</div>
        <div className="text-small text-muted">{numCaption(t)}{t.noRevenue ? `; ${tl("numbers.profit.noRevenue")}` : t.label ? `; ${t.label.replace(/^≈,\s*/, "")}` : ""}</div>
        <p className="mt-3 text-body font-semibold" data-verdict>{r.verdict}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">{r.businesses.map((b) => <BizCard key={b.business} b={b} />)}</div>
      {r.unallocatedCents !== 0 && (
        <p className="text-small text-muted" data-unallocated>
          Не отнесено ни к одному бизнесу: {eurC(r.unallocatedCents)} (общие расходы и реклама без привязки к бизнесу). Они уже вычтены из «Заработали».
        </p>
      )}
    </section>
  );
}
