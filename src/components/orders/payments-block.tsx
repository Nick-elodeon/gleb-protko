"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Dialog, Sheet } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { fmtDateTime } from "@/components/ui/datetime";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";

export type PaymentView = { id: string; paidAt: string; amountCents: number; method: string; kind: string; note: string; by: string; voidedAt: string | null; voidReason: string | null };
const METHODS = [["cash", "Наличные"], ["card", "Карта"], ["transfer", "Перевод"], ["other", "Другое"]] as const;
const KINDS = [["prepay", "Предоплата"], ["payment", "Оплата"], ["refund", "Возврат"], ["other", "Другое"]] as const;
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
  const [open, setOpen] = useState(false);
  const [voiding, setVoiding] = useState<PaymentView | null>(null);

  // форма платежа
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("transfer");
  const [kind, setKind] = useState("payment");
  const [paidAt, setPaidAt] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const keyRef = useRef("");
  const [reason, setReason] = useState("");
  const [voidErr, setVoidErr] = useState<string | null>(null);

  const openForm = () => {
    keyRef.current = crypto.randomUUID(); // один ключ на открытие формы: двойной клик и повтор после обрыва = одна запись
    const suggest = prepayMissing > 0 ? prepayMissing : Math.max(0, balance);
    setAmount(suggest > 0 ? String(suggest / 100).replace(".", ",") : "");
    setKind(prepayMissing > 0 ? "prepay" : "payment");
    setMethod("transfer"); setPaidAt(new Date().toISOString()); setNote(""); setOver(false); setErr(null); setOpen(true);
  };
  useEffect(() => { if (autoOpen) openForm(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const cents = parseMoney(amount);
  const overpay = cents !== null && kind !== "refund" && cents > Math.max(0, balance);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    if (cents === null || cents <= 0) { setErr("Введите сумму больше нуля, например 120,50"); return; }
    if (overpay && !over) { setErr(`Сумма больше остатка (${eur(Math.max(0, balance))}). Отметьте «всё равно записать», если это не опечатка.`); return; }
    busyRef.current = true; setBusy(true); setErr(null);
    try {
      const r = await api<{ duplicate: boolean }>("/api/payments", { method: "POST", body: { orderId, amount: amount.trim(), method, kind, paidAt, note, clientKey: keyRef.current } });
      setOpen(false);
      toast.ok(r.duplicate ? "Этот платёж уже записан" : `${kind === "refund" ? "Возврат" : "Оплата"} ${eur(cents)} записана`);
      router.refresh();
    } catch (x) { setErr(errorMessage(x)); }
    finally { busyRef.current = false; setBusy(false); }
  };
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
        <button className="btn-primary" onClick={openForm}>Принять оплату</button>
      </div>
      <div className="grid grid-cols-3 gap-2 px-4 py-4 text-sm">
        <div><div className="text-xs text-muted">Сумма</div><div className="num text-[17px] font-semibold">{eur(totalCents)}</div></div>
        <div><div className="text-xs text-muted">Оплачено</div><div className="num text-[17px] font-semibold">{eur(paidCents)}</div></div>
        <div><div className="text-xs text-muted">Остаток</div><div className={clsx("num text-[17px] font-semibold", balance > 0 ? "text-warn" : balance < 0 ? "text-bad" : "text-ok")}>{eur(balance)}</div></div>
        {balance < 0 && <p className="col-span-3 text-xs text-bad">Оплачено больше суммы заказа на {eur(-balance)}: проверьте платежи или оформите возврат.</p>}
        {totalCents === 0 && <p className="col-span-3 text-xs text-muted">Сумма заказа не задана: заполните позиции, составьте КП или укажите сумму в деталях.</p>}
        {prepayPercent !== null && prepayCents > 0 && (
          <p className="col-span-3 text-xs text-muted">Предоплата {prepayPercent}%: {eur(prepayCents)}. {prepayMissing > 0 ? <span className="font-semibold text-warn">Не внесено {eur(prepayMissing)}.</span> : <span className="font-semibold text-ok">Внесена.</span>}</p>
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
              <div className={clsx("num font-semibold", p.voidedAt && "line-through", p.amountCents < 0 && !p.voidedAt && "text-bad")}>{eur(p.amountCents)}</div>
              {canVoid && !p.voidedAt && <button className="btn-quiet min-h-[36px] text-xs" onClick={() => { setVoiding(p); setReason(""); setVoidErr(null); }}>Отменить</button>}
            </li>
          ))}
        </ul>
      )}

      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="Принять оплату"
        footer={<><button type="button" className="btn-quiet" onClick={() => setOpen(false)} disabled={busy}>Отмена</button><button form="pay-form" className="btn-primary" disabled={busy}>{busy ? "Записываю…" : kind === "refund" ? "Записать возврат" : "Принять"}</button></>}>
        <form id="pay-form" onSubmit={submit} className="space-y-3 pt-1">
          <label className="block"><span className="label">Сумма, €</span>
            <input className="input num text-lg" inputMode="decimal" autoComplete="off" data-autofocus value={amount} onChange={(e) => { setAmount(e.target.value); setOver(false); }} placeholder="120,50" aria-invalid={amount !== "" && cents === null} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label><span className="label">Способ</span><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label><span className="label">Вид</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          </div>
          <DateTimeField label="Когда получена" value={paidAt} onChange={setPaidAt} />
          <label className="block"><span className="label">Комментарий</span><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Например: перевод Swedbank" /></label>
          {kind === "refund" && <p className="text-xs text-muted">Возврат вводится положительной суммой: в журнале он будет записан со знаком минус.</p>}
          {overpay && <label className="flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm"><input type="checkbox" className="mt-1" checked={over} onChange={(e) => setOver(e.target.checked)} />Сумма больше остатка ({eur(Math.max(0, balance))}). Всё равно записать.</label>}
          {err && <p role="alert" className="text-sm text-bad">{err}</p>}
        </form>
      </Sheet>

      <Dialog open={!!voiding} onClose={() => !busy && setVoiding(null)} title="Отменить платёж?" size="sm" description={voiding ? `${kindLabel(voiding.kind)} ${eur(voiding.amountCents)} останется в журнале, но уйдёт из сумм.` : undefined}
        footer={<><button className="btn-quiet" onClick={() => setVoiding(null)} disabled={busy}>Не отменять</button><button className="btn-danger" onClick={doVoid} disabled={busy}>{busy ? "Отменяю…" : "Отменить платёж"}</button></>}>
        <label className="block"><span className="label">Причина</span><input className="input" data-autofocus value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Например: опечатка, вместо 620 набрали 6200" /></label>
        {voidErr && <p role="alert" className="mt-2 text-sm text-bad">{voidErr}</p>}
      </Dialog>
    </section>
  );
}
