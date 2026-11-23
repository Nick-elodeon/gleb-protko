import Link from "next/link";
import type { DealExtras, FieldLine } from "@/lib/import/bitrix/card";
import { fmtMoney } from "@/lib/money";
import { dm } from "@/lib/time";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";
import { RevealSecret } from "./reveal-secret";

const ICON: Record<string, string> = { email: "mail", call: "phone", chat: "chat", meeting: "calendar", task: "check", lead: "inbox" };

function Lines({ lines }: { lines: FieldLine[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-2.5 text-sm sm:grid-cols-2">
      {lines.map((l) => (
        <div key={l.code} className="min-w-0">
          <dt className="text-xs text-muted">{l.label}</dt>
          <dd className="whitespace-pre-line break-words">{l.links?.length
            ? <span className="flex flex-wrap gap-x-3">{l.links.map((f) => <a key={f.href} href={f.href} target="_blank" rel="noreferrer noopener" className="font-semibold text-primary">{f.name}</a>)}</span>
            : l.text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Свои поля сделки из Bitrix: главное открыто, служебное свёрнуто, чувствительное — только подпись и «Показать» для владельца. */
export function BitrixFields({ x, dealId, owner }: { x: DealExtras; dealId: string; owner: boolean }) {
  if (!x.main.length && !x.service.length && !x.sensitive.length) return null;
  return (
    <section className="card p-4" aria-labelledby="bx-fields-h">
      <h2 id="bx-fields-h" className="h2 mb-3">{t("orders.bitrix.card.fields")}</h2>
      {x.main.length > 0 ? <Lines lines={x.main} /> : <p className="text-sm text-muted">{t("orders.bitrix.card.noFields")}</p>}
      {x.sensitive.length > 0 && (
        <dl className="mt-3 grid gap-x-4 gap-y-2.5 border-t border-line pt-3 text-sm sm:grid-cols-2">
          {x.sensitive.map((s) => (
            <div key={s.code}><dt className="text-xs text-muted">{s.label}</dt>
              <dd>{owner ? <RevealSecret type="deal" id={dealId} field={s.code} /> : <span className="text-muted">{t("orders.bitrix.card.hidden")}</span>}</dd></div>
          ))}
        </dl>
      )}
      {x.service.length > 0 && (
        <details className="mt-3 border-t border-line pt-3">
          <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold">{t("orders.bitrix.card.allFields", { n: x.service.length })}</summary>
          <div className="pt-2"><Lines lines={x.service} /></div>
        </details>
      )}
    </section>
  );
}

export function BitrixRows({ x }: { x: DealExtras }) {
  if (!x.rows.length) return null;
  return (
    <section className="card p-4" aria-labelledby="bx-rows-h">
      <h2 id="bx-rows-h" className="h2 mb-2">{t("orders.bitrix.card.rows")}</h2>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-normal">{t("orders.bitrix.card.rowName")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.card.rowQty")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.card.rowPrice")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.card.rowSum")}</th></tr></thead>
        <tbody className="divide-y divide-line">
          {x.rows.map((r) => (
            <tr key={r.id}><td className="py-1.5 pr-2">{r.name}</td><td className="num py-1.5 text-right">{Number(r.quantity).toLocaleString("ru-RU")} {r.unit}</td>
              <td className="num py-1.5 text-right">{fmtMoney(r.priceCents)}</td><td className="num py-1.5 text-right">{fmtMoney(Math.round(r.priceCents * Number(r.quantity)))}</td></tr>
          ))}
        </tbody>
        <tfoot><tr className="font-semibold"><td className="pt-2" colSpan={3}>{t("orders.bitrix.card.rowsTotal")}</td><td className="num pt-2 text-right">{fmtMoney(x.rowsTotalCents)}</td></tr></tfoot>
      </table>
    </section>
  );
}

export function BitrixCompany({ x, owner }: { x: DealExtras; owner: boolean }) {
  const c = x.company;
  if (!c) return null;
  const lines: [string, string | null][] = [[t("orders.bitrix.card.regNo"), c.regNo], [t("orders.bitrix.card.legalAddress"), c.legalAddress], [t("orders.bitrix.card.bank"), c.bank], [t("orders.bitrix.card.phone"), c.phone], [t("orders.bitrix.card.email"), c.email]];
  return (
    <div className="card p-4">
      <h3 className="mb-1 text-label font-semibold tracking-wide text-muted">{t("orders.bitrix.card.company")}</h3>
      <p className="font-semibold">{c.name || t("orders.bitrix.noName")}</p>
      <dl className="mt-2 space-y-1.5 text-sm">
        {lines.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="break-words">{v}</dd></div>)}
        {c.hasAccount && <div><dt className="text-xs text-muted">{t("orders.bitrix.card.account")}</dt><dd>{owner ? <RevealSecret type="company" id={c.id} field="account" /> : <span className="text-muted">{t("orders.bitrix.card.hidden")}</span>}</dd></div>}
      </dl>
    </div>
  );
}

/** История из Bitrix: письма, звонки, дела, чаты и заявка. Первые 10 открыты, остальные — по кнопке. */
export function BitrixHistory({ x }: { x: DealExtras }) {
  if (!x.history.length && !x.smart.length) return null;
  const item = (h: DealExtras["history"][number]) => (
    <li key={h.id} className="flex gap-3 px-4 py-2.5 text-sm">
      <Icon name={ICON[h.kind] ?? "note"} className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
      <span className="min-w-0 flex-1 break-words">{h.text}<span className="block text-xs text-muted">{dm(h.at, true)}</span></span>
    </li>
  );
  return (
    <section aria-labelledby="bx-hist-h" className="space-y-2">
      <h2 id="bx-hist-h" className="h2">{t("orders.bitrix.card.history")}</h2>
      {x.history.length > 0 && <ol className="card divide-y divide-line">{x.history.slice(0, 10).map(item)}</ol>}
      {x.history.length > 10 && (
        <details className="card">
          <summary className="min-h-[44px] cursor-pointer px-4 py-3 text-sm font-semibold">{t("orders.bitrix.card.historyMore", { n: x.history.length - 10 })}</summary>
          <ol className="divide-y divide-line border-t border-line">{x.history.slice(10).map(item)}</ol>
        </details>
      )}
      {x.smart.length > 0 && (
        <div className="card p-4 text-sm">
          <h3 className="mb-1.5 font-semibold">{t("orders.bitrix.card.subprocesses")}</h3>
          <ul className="divide-y divide-line">{x.smart.map((s) => (
            <li key={s.id} className="py-2 first:pt-0 last:pb-0">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 break-words font-semibold">{s.title}</span>
                {s.amountCents > 0 && <span className="num shrink-0">{fmtMoney(s.amountCents)}</span>}
              </div>
              <p className="text-xs text-muted">{[s.type, s.stage].filter(Boolean).join(" · ")}</p>
              {s.fields.length > 0 && <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">{s.fields.map((f) => <div key={f.label}><dt className="inline text-muted">{f.label}: </dt><dd className="inline">{f.text}</dd></div>)}</dl>}
            </li>
          ))}</ul>
        </div>
      )}
      <p className="text-xs text-muted">{t("orders.bitrix.card.historyNote")} <Link href="?tab=activity" className="font-semibold text-primary">{t("common.common.vsyaAktivnost")}</Link></p>
    </section>
  );
}
