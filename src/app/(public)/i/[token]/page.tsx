import { openLinkPage } from "@/lib/links";
import { loadPublicInvoice } from "@/lib/billing/public";
import { it } from "@/lib/billing/texts";
import { Banner, money } from "@/lib/orders-public/ui";
import { LinkGoneView, PublicCard, PublicShell } from "../../_components/shell";

export const metadata = { title: "Счёт" };

const fmtDate = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "");
const qty = (q: string) => { const n = Number(q); return Number.isInteger(n) ? String(n) : String(n).replace(".", ","); };

/**
 * `/i/<token>` — счёт для клиента (5C): позиции, итог, реквизиты для оплаты, статус и PDF. Без входа и без форм: сервер-компонент
 * без клиентского JS. Токен проверяет middleware (один и тот же 410), здесь — повторно; черновик и аннулированный счёт ссылки не имеют.
 */
export default async function InvoicePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await openLinkPage(token, "invoice");
  if (!r.ok) return <LinkGoneView />;
  const v = await loadPublicInvoice(r.link.refId);
  if (!v || v.hidden || v.invoice.status === "void") return <LinkGoneView />;
  const { invoice: inv, lines, lang } = v;
  const t = (k: Parameters<typeof it>[1]) => it(lang, k);
  const s = inv.seller;
  const left = inv.totalCents - inv.paidCents;
  const status = inv.status === "paid" ? "status_paid" : inv.status === "partial" ? "status_partial" : "status_issued";
  const sellerRows = [s.address, s.regNo && `${t("reg")} ${s.regNo}`, s.vatNo && `${t("vatNo")} ${s.vatNo}`, s.phone, s.email].filter(Boolean) as string[];

  return (
    <PublicShell business={inv.business} lang={lang}>
      <div className="space-y-5">
        <div>
          <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">{inv.kind === "credit" ? t("credit") : t("invoice")} {inv.number}</h1>
          <p className="mt-2 text-[15px] text-ink-2">{t("issued")}: <b>{fmtDate(inv.issueDate)}</b>{inv.dueDate && inv.kind === "invoice" && <>{" · "}{t("due")}: <b>{fmtDate(inv.dueDate)}</b></>}</p>
        </div>

        <Banner tone={inv.status === "paid" ? "ok" : "info"}><span className="font-semibold">{t(status)}</span>{inv.status === "paid" && <span className="text-ink-2"> · {t("thanks")}</span>}</Banner>
        {v.sellerMissing && <Banner tone="warn">{t("noSeller")}</Banner>}

        <PublicCard className="!p-0">
          <h2 className="sr-only">{t("item")}</h2>
          <ul className="divide-y divide-line">
            {lines.map((l) => (
              <li key={l.id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="break-words text-[16px] font-semibold leading-snug">{l.title}</div>
                  <div className="mt-0.5 text-[14px] text-muted">{qty(l.qty)} {l.unit} × {money(l.priceCents)}</div>
                </div>
                <div className="num shrink-0 text-[16px] font-semibold">{money(l.totalCents)}</div>
              </li>
            ))}
          </ul>
          <dl className="space-y-1.5 border-t border-line px-4 py-4 text-[15px] sm:px-5">
            {inv.discountCents !== 0 && <>
              <div className="flex justify-between"><dt className="text-ink-2">{t("subtotal")}</dt><dd className="num">{money(inv.subtotalCents)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-2">{t("discount")} {inv.discountLabel} {Number(inv.discountPercent)}%</dt><dd className="num">−{money(Math.abs(inv.discountCents))}</dd></div>
            </>}
            {inv.vat.mode !== "off" && <>
              <div className="flex justify-between text-muted"><dt>{t("net")}</dt><dd className="num">{money(inv.netCents)}</dd></div>
              <div className="flex justify-between text-muted"><dt>{t("vat")} {inv.vat.rate}%</dt><dd className="num">{money(inv.vatCents)}</dd></div>
            </>}
            <div className="flex items-baseline justify-between border-t border-line pt-2 text-[20px] font-bold"><dt>{t("total")}</dt><dd className="num">{money(inv.totalCents)}</dd></div>
            {inv.paidCents > 0 && inv.kind === "invoice" && <>
              <div className="flex justify-between"><dt className="text-ink-2">{t("paid")}</dt><dd className="num">{money(inv.paidCents)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-2">{t("left")}</dt><dd className="num font-semibold">{money(Math.max(0, left))}</dd></div>
            </>}
          </dl>
        </PublicCard>

        {v.payLink && (
          <a href={v.payLink.url} rel="noopener noreferrer" className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-home px-5 text-[16px] font-semibold text-white sm:w-auto">{t("payNow")}</a>
        )}

        {inv.kind === "invoice" && (s.iban || s.bank) && inv.status !== "paid" && (
          <PublicCard>
            <h2 className="text-[16px] font-bold">{s.name}</h2>
            <div className="mt-2 space-y-0.5 break-words text-[15px] text-ink-2">
              {s.iban && <div>{t("iban")}: <b className="num">{s.iban}</b></div>}
              {s.bank && <div>{t("bank")}: {s.bank}</div>}
              <div>{t("reference")} <b>{inv.number}</b></div>
            </div>
          </PublicCard>
        )}

        {sellerRows.length > 0 && (
          <details className="rounded-2xl border border-line bg-white p-4 sm:px-5"><summary className="cursor-pointer text-[16px] font-semibold">{t("seller")}</summary>
            <div className="mt-3 space-y-0.5 break-words text-[15px] text-ink-2"><div className="font-semibold text-ink">{s.name}</div>{sellerRows.map((x, i) => <div key={i}>{x}</div>)}</div></details>
        )}

        <a href={`/i/${token}/pdf`} className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl border border-line bg-white px-5 text-[16px] font-semibold sm:w-auto">{t("pdf")}</a>
      </div>
    </PublicShell>
  );
}
