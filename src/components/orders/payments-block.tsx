"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { PayButton, PAY_KINDS, PAY_METHODS } from "./pay-sheet";
import { fmtDateTime } from "@/components/ui/datetime";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";

export type PaymentView = { id: string; paidAt: string; amountCents: number; method: string; kind: string; note: string; by: string; voidedAt: string | null; voidReason: string | null };
const METHODS = PAY_METHODS;
const KINDS = PAY_KINDS;
const kindLabel = (k: string) => KINDS.find(([x]) => x === k)?.[1] ?? k;
const methodLabel = (k: string) => METHODS.find(([x]) => x === k)?.[1] ?? k;
const eur = (c: number) => fmtMoney(c, { decimals: "always" });

/** «Оплата» в заказе: сумма, оплачено, остаток, предоплата; журнал платежей; «Принять оплату» и отмена ошибочного платежа. */
export function PaymentsBlock({ orderId, totalCents, paidCents, prepaidCents, prepayCents, prepayPercent, payments, canVoid, autoOpen }: {
  autoOpen?: boolean; orderId: string; totalCents: number; paidCents: number; prepaidCents: number; prepayCents: number; prepayPercent: number | null; payments: PaymentView[]; canVoid: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const balance = totalCents - paidCents;
  const prepayMissing = Math.max(0, prepayCents - prepaidCents);
  const [voiding, setVoiding] = useState<PaymentView | null>(null);

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [reason, setReason] = useState("");
  const [voidErr, setVoidErr] = useState<string | null>(null);

  const doVoid = async () => {
    if (!voiding || busyRef.current) return;
    if (reason.trim().length < 3) { setVoidErr("Укажите причину отмены: хотя бы несколько слов"); return; }
    busyRef.current = true; setBusy(true); setVoidErr(null);
    try {
      await api(`/api/payments/${voiding.id}`, { method: "DELETE", body: { reason: reason.trim() } });
      setVoiding(null); setReason(""); toast.ok("Платёж отменён, суммы пересчитаны"); router.refresh();
    } catch (x) { setVoidErr(errorMessage(x)); }
    finally { busyRef.current = false; setBusy(false); }
  };

  return (
    <section className="card" aria-labelledby="pay-h">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 id="pay-h" className="h2">Оплата</h2>
        <PayButton orderId={orderId} totalCents={totalCents} paidCents={paidCents} prepayCents={prepayCents} prepaidCents={prepaidCents} autoOpen={autoOpen} className="btn-primary min-h-[44px]" />
      </div>
      <div className="grid grid-cols-3 gap-2 px-4 py-4 text-sm">
        <div><div className="text-xs text-muted">Сумма</div><div className="num text-[17px] font-semibold">{eur(totalCents)}</div></div>
        <div><div className="text-xs text-muted">Оплачено</div><div className="num text-[17px] font-semibold">{eur(paidCents)}</div></div>
        <div><div className="text-xs text-muted">Остаток</div><div className={clsx("num text-[17px] font-semibold", balance > 0 ? "text-warn-text" : balance < 0 ? "text-bad-text" : "text-ok-text")}>{eur(balance)}</div></div>
        {balance < 0 && <p className="col-span-3 text-xs text-bad-text">Оплачено больше суммы заказа на {eur(-balance)}: проверьте платежи или оформите возврат.</p>}
        {totalCents === 0 && <p className="col-span-3 text-xs text-muted">Сумма заказа не задана: заполните позиции, составьте КП или укажите сумму в деталях.</p>}
        {prepayPercent !== null && prepayCents > 0 && (
          <p className="col-span-3 text-xs text-muted">Предоплата {prepayPercent}%: {eur(prepayCents)}. {prepayMissing > 0 ? <span className="font-semibold text-warn-text">Не внесено {eur(prepayMissing)}.</span> : <span className="font-semibold text-ok-text">Внесена.</span>}</p>
        )}
      </div>
      {payments.length === 0 ? <p className="border-t border-line px-4 py-3 text-sm text-muted">Платежей пока нет.</p> : (
        <ul className="divide-y divide-line border-t border-line">
          {payments.map((p) => (
            <li key={p.id} className={clsx("flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-2.5 text-sm", p.voidedAt && "bg-stone/60 text-muted")}>
              <div className="min-w-0 flex-1">
                <div className={clsx("font-medium", p.voidedAt && "line-through")}>{kindLabel(p.kind)}, {methodLabel(p.method).toLowerCase()}{p.note && <span className="font-normal text-muted"> · {p.note}</span>}</div>
                <div className="text-xs text-muted">{fmtDateTime(p.paidAt, { year: true })}{p.by && `, ${p.by}`}{p.voidedAt && ` · отменён: ${p.voidReason}`}</div>
              </div>
              <div className={clsx("num font-semibold", p.voidedAt && "line-through", p.amountCents < 0 && !p.voidedAt && "text-bad-text")}>{eur(p.amountCents)}</div>
              {canVoid && !p.voidedAt && <button className="btn-quiet min-h-[44px] px-3 text-xs" onClick={() => { setVoiding(p); setReason(""); setVoidErr(null); }}>Отменить</button>}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!voiding} onClose={() => !busy && setVoiding(null)} title="Отменить платёж?" size="sm" description={voiding ? `${kindLabel(voiding.kind)} ${eur(voiding.amountCents)} останется в журнале, но уйдёт из сумм.` : undefined}
        footer={<><button className="btn-quiet" onClick={() => setVoiding(null)} disabled={busy}>Не отменять</button><button className="btn-danger" onClick={doVoid} disabled={busy}>{busy ? "Отменяю…" : "Отменить платёж"}</button></>}>
        <label className="block"><span className="label">Причина</span><input className="input" data-autofocus value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Например: опечатка, вместо 620 набрали 6200" /></label>
        {voidErr && <p role="alert" className="mt-2 text-sm text-bad-text">{voidErr}</p>}
      </Dialog>
    </section>
  );
}
