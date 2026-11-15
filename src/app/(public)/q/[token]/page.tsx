import { openLinkPage } from "@/lib/links";
import { loadPublicQuote } from "@/lib/quote-public";
import { lineTotal, toCents } from "@/lib/money";
import { dateFmt, unitFor, qty } from "@/lib/quote-html";
import { Banner, ContactBlock, Field, INPUT, money } from "@/lib/orders-public/ui";
import { Honeypot, LinkGoneView, PublicButton, PublicCard, PublicShell } from "../../_components/shell";
import { qLang, qt, type QKey } from "../_text";

export const metadata = { title: "Коммерческое предложение" };

/**
 * `/q/<token>` — интерактивное КП (4A): позиции, НДС, итог, срок, «Принять» (имя, один шаг), «Задать вопрос».
 * Серверный компонент без клиентского JS; формы — обычный POST (303 назад с `?sent=`). Просмотр считает `openLinkPage`.
 */
export default async function QuotePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const sent = (await searchParams).sent;
  const r = await openLinkPage(token, "quote", { count: !sent });
  if (!r.ok) return <LinkGoneView />;
  const v = await loadPublicQuote(r.link.refId);
  if (!v || v.hidden) return <LinkGoneView />; // черновик и КП «на согласовании» по ссылке недоступны
  const { quote: q, totals: T, company: c, vat } = v;
  const lang = qLang(q.language);
  const t = (k: QKey) => qt(lang, k);
  const canAccept = q.status === "sent" && !v.expired;
  const until = q.validUntil ? t("until").replace("{date}", dateFmt(q.validUntil, lang)) : "";
  const reqRows = [c.address, c.regNo && `${t("reg")} ${c.regNo}`, c.vatNo && `${t("vat")} ${c.vatNo}`, c.phone, c.email, c.showBank && c.iban && `${t("iban")} ${c.iban}`, c.showBank && c.bank && `${t("bank")} ${c.bank}`].filter(Boolean) as string[];
  const stickySum = money(T.total);

  return (
    <PublicShell business="homestory" lang={lang}>
      <div className={canAccept ? "space-y-5 pb-24" : "space-y-5"}>
        <div>
          <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">{t("offer")} №{q.number}</h1>
          <p className="mt-2 text-[15px] text-ink-2">
            {v.firstName && <>{t("for")}: <b>{v.firstName}</b>{" · "}</>}
            {q.validUntil && <>{t("valid")}: <b>{dateFmt(q.validUntil, lang)}</b></>}
            {v.orderNumber ? <span className="text-muted">{" · "}{t("order")} {v.orderNumber}</span> : null}
          </p>
        </div>

        {sent === "accept" && <Banner tone="ok"><p className="font-semibold">{t("sentAccept")}</p><p className="mt-1 text-ink-2">{t("sentAcceptText")}</p></Banner>}
        {sent === "question" && <Banner tone="ok"><p className="font-semibold">{t("sentQuestion")}</p><p className="mt-1 text-ink-2">{t("sentQuestionText")}</p></Banner>}
        {q.status === "accepted" && sent !== "accept" && <Banner tone="ok">{t("accepted")}{q.acceptedAt ? <span className="text-muted"> {t("acceptedAt")}: {dateFmt(q.acceptedAt.toISOString().slice(0, 10), lang)}</span> : null}</Banner>}
        {q.status === "declined" && <Banner tone="warn">{t("declined")}</Banner>}
        {v.expired && q.status === "sent" && <Banner tone="warn">{t("expired")}</Banner>}

        <p className="text-[16px]">{v.greeting.replace(/\{имя\}/g, v.firstName)}</p>

        <PublicCard className="!p-0">
          <h2 className="sr-only">{t("items")}</h2>
          <ul className="divide-y divide-line">
            {q.lines.map((l, i) => (
              <li key={i} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="break-words text-[16px] font-semibold leading-snug">{l.title}</div>
                  <div className="mt-0.5 text-[14px] text-muted">{qty(l.qty)} {unitFor(l.unit, lang)} {t("pcs")} {money(toCents(l.price))}</div>
                </div>
                <div className="num shrink-0 text-[16px] font-semibold">{money(lineTotal(l.qty, toCents(l.price)))}</div>
              </li>
            ))}
          </ul>
          <dl className="space-y-1.5 border-t border-line px-4 py-4 text-[15px] sm:px-5">
            {T.discount > 0 && <>
              <div className="flex justify-between"><dt className="text-ink-2">{t("subtotal")}</dt><dd className="num">{money(T.subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-2">{t("discount")} {q.discountLabel} {Number(q.discountPercent)}%</dt><dd className="num">−{money(T.discount)}</dd></div>
            </>}
            {vat.showLine && T.vat && <div className="flex justify-between text-muted"><dt>{vat.mode === "included" ? t("vatIn") : t("vatOut")} {vat.rate}%</dt><dd className="num">{money(T.vat.vat)}</dd></div>}
            <div className="flex items-baseline justify-between border-t border-line pt-2 text-[20px] font-bold"><dt>{t("total")}</dt><dd className="num">{money(T.total)}</dd></div>
            {T.prepay > 0 && <>
              <div className="flex justify-between"><dt className="text-ink-2">{t("prepay")} {Number(q.prepayPercent)}%</dt><dd className="num font-semibold">{money(T.prepay)}</dd></div>
              <div className="flex justify-between text-muted"><dt>{t("balance")}</dt><dd className="num">{money(T.balance)}</dd></div>
            </>}
          </dl>
        </PublicCard>

        {(canAccept || q.status === "accepted") && (
          <PublicCard>
            <h2 className="text-[18px] font-bold">{t("nextTitle")}</h2>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-[15px] text-ink-2">
              <li>{T.prepay > 0 ? t("nextPay").replace("{sum}", money(T.prepay)).replace("{until}", until) : t("nextNoPay")}</li>
              {T.prepay > 0 && c.showBank && c.iban && <li>{t("bankHint")}</li>}
            </ol>
          </PublicCard>
        )}

        {q.terms.trim() && (
          <details className="rounded-2xl border border-line bg-white p-4 sm:px-5"><summary className="cursor-pointer text-[16px] font-semibold">{t("terms")}</summary><p className="mt-3 whitespace-pre-line break-words text-[15px] text-ink-2">{q.terms}</p></details>
        )}
        {reqRows.length > 0 && (
          <details className="rounded-2xl border border-line bg-white p-4 sm:px-5"><summary className="cursor-pointer text-[16px] font-semibold">{t("req")}</summary><div className="mt-3 space-y-0.5 break-words text-[15px] text-ink-2">{reqRows.map((x, i) => <div key={i}>{x}</div>)}</div></details>
        )}

        {canAccept && sent !== "accept" && (
          <PublicCard className="scroll-mt-4">
            <div id="accept" className="scroll-mt-4" />
            <h2 className="text-[20px] font-bold">{t("acceptTitle")}</h2>
            <p className="mt-1 text-[15px] text-ink-2">{t("acceptLead")}</p>
            <form method="post" action={`/q/${token}/accept`} className="relative mt-4 space-y-4">
              <Honeypot />
              <Field label={t("name")}><input name="name" required minLength={2} maxLength={120} autoComplete="name" className={INPUT} /></Field>
              <label className="flex items-start gap-3 text-[15px]"><input type="checkbox" name="agree" required className="mt-1 h-5 w-5 shrink-0" /><span>{t("agree")}: {money(T.total)}</span></label>
              <PublicButton business="homestory" type="submit">{t("accept")}</PublicButton>
            </form>
          </PublicCard>
        )}

        {q.status !== "declined" && sent !== "question" && (
          <PublicCard>
            <h2 className="text-[18px] font-bold">{t("askTitle")}</h2>
            <p className="mt-1 text-[15px] text-ink-2">{t("askLead")}</p>
            <form method="post" action={`/q/${token}/question`} className="relative mt-4 space-y-4">
              <Honeypot />
              <Field label={t("askText")}><textarea name="text" required minLength={3} maxLength={2000} rows={4} className={INPUT} /></Field>
              <Field label={t("askName")} hint={t("optional")}><input name="name" maxLength={120} autoComplete="name" className={INPUT} /></Field>
              <Field label={t("askContact")} hint={t("optional")}><input name="contact" maxLength={120} autoComplete="email" className={INPUT} /></Field>
              <button type="submit" className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl border border-ink/30 bg-white px-5 text-[16px] font-semibold sm:w-auto">{t("askSend")}</button>
            </form>
          </PublicCard>
        )}

        <ContactBlock title={t("questions")} manager={v.managerName} phone={c.phone} call={t("call")} write={t("write")} />
      </div>

      {canAccept && sent !== "accept" && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-white/95 px-5 py-3 backdrop-blur" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
          <div className="mx-auto max-w-xl">
            <a href="#accept" className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-home px-5 text-[16px] font-semibold text-white">{t("acceptSticky").replace("{sum}", stickySum)}</a>
          </div>
        </div>
      )}
    </PublicShell>
  );
}
