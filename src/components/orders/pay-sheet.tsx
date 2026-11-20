"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Sheet } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";

export const PAY_METHODS = [["cash", "Наличные"], ["card", "Карта"], ["transfer", "Перевод"], ["other", "Другое"]] as const;
export const PAY_KINDS = [["prepay", "Предоплата"], ["payment", "Оплата"], ["refund", "Возврат"], ["other", "Другое"]] as const;
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const LAST_METHOD = "gp.lastPayMethod";

/** Кнопка «Принять оплату» и нижний лист платежа: общий для заказа и «Финансов». Способ по умолчанию — последний выбранный. */
export function PayButton({ orderId, totalCents, paidCents, prepayCents = 0, prepaidCents = 0, autoOpen, label = "Принять оплату", className = "btn-primary" }: {
  orderId: string; totalCents: number; paidCents: number; prepayCents?: number; prepaidCents?: number; autoOpen?: boolean; label?: string; className?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const balance = totalCents - paidCents;
  const prepayMissing = Math.max(0, prepayCents - prepaidCents);
  const [open, setOpen] = useState(false);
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
  const fid = `pay-form-${orderId}`;

  const openForm = () => {
    keyRef.current = crypto.randomUUID(); // один ключ на открытие формы: двойной клик и повтор после обрыва = одна запись
    const suggest = prepayMissing > 0 ? prepayMissing : Math.max(0, balance);
    setAmount(suggest > 0 ? String(suggest / 100).replace(".", ",") : "");
    setKind(prepayMissing > 0 ? "prepay" : "payment");
    let last = "transfer";
    try { const m = localStorage.getItem(LAST_METHOD); if (m && PAY_METHODS.some(([k]) => k === m)) last = m; } catch { /* нет доступа к хранилищу */ }
    setMethod(last); setPaidAt(new Date().toISOString()); setNote(""); setOver(false); setErr(null); setOpen(true);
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
      try { localStorage.setItem(LAST_METHOD, method); } catch { /* ок */ }
      setOpen(false);
      toast.ok(r.duplicate ? "Этот платёж уже записан" : `${kind === "refund" ? "Возврат" : "Оплата"} ${eur(cents)} записана`);
      router.refresh();
    } catch (x) { setErr(errorMessage(x)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return (
    <>
      <button className={className} onClick={openForm}>{label}</button>
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="Принять оплату"
        footer={<><button type="button" className="btn-quiet" onClick={() => setOpen(false)} disabled={busy}>Отмена</button><button form={fid} className="btn-primary" disabled={busy}>{busy ? "Записываю…" : kind === "refund" ? "Записать возврат" : "Принять"}</button></>}>
        <form id={fid} onSubmit={submit} className="space-y-3 pt-1">
          <label className="block"><span className="label">Сумма, €</span>
            <input className="input num text-lg" inputMode="decimal" autoComplete="off" data-autofocus value={amount} onChange={(e) => { setAmount(e.target.value); setOver(false); }} placeholder="120,50" aria-invalid={amount !== "" && cents === null} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label><span className="label">Способ</span><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{PAY_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label><span className="label">Вид</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>{PAY_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          </div>
          <DateTimeField label="Когда получена" value={paidAt} onChange={setPaidAt} />
          <label className="block"><span className="label">Комментарий</span><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Например: перевод Swedbank" /></label>
          {kind === "refund" && <p className="text-xs text-muted">Возврат вводится положительной суммой: в журнале он будет записан со знаком минус.</p>}
          {overpay && <label className="flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm"><input type="checkbox" className="mt-1" checked={over} onChange={(e) => setOver(e.target.checked)} />Сумма больше остатка ({eur(Math.max(0, balance))}). Всё равно записать.</label>}
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
        </form>
      </Sheet>
    </>
  );
}
