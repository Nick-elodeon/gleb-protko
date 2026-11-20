"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Sheet } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";
import { t } from "@/i18n";

export const PAY_METHODS = () => [["cash", t("orders.paySheet.nalichnye")], ["card", t("orders.paySheet.karta")], ["transfer", t("orders.paySheet.perevod")], ["other", t("common.common.drugoe")]] as const;
export const PAY_KINDS = () => [["prepay", t("orders.paySheet.predoplata")], ["payment", t("orders.common.oplata")], ["refund", t("orders.paySheet.vozvrat")], ["other", t("common.common.drugoe")]] as const;
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const LAST_METHOD = "gp.lastPayMethod";

/** Кнопка «Принять оплату» и нижний лист платежа: общий для заказа и «Финансов». Способ по умолчанию — последний выбранный. */
export function PayButton({ orderId, totalCents, paidCents, prepayCents = 0, prepaidCents = 0, autoOpen, label = t("orders.common.prinyatOplatu"), className = "btn-primary" }: {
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
    try { const m = localStorage.getItem(LAST_METHOD); if (m && PAY_METHODS().some(([k]) => k === m)) last = m; } catch { /* нет доступа к хранилищу */ }
    setMethod(last); setPaidAt(new Date().toISOString()); setNote(""); setOver(false); setErr(null); setOpen(true);
  };
  useEffect(() => { if (autoOpen) openForm(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const cents = parseMoney(amount);
  const overpay = cents !== null && kind !== "refund" && cents > Math.max(0, balance);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    if (cents === null || cents <= 0) { setErr(t("orders.paySheet.vvediteSummuBolsheNulya")); return; }
    if (overpay && !over) { setErr(t("orders.paySheet.summaBolsheOstatkaOtmette", { balance: eur(Math.max(0, balance)) })); return; }
    busyRef.current = true; setBusy(true); setErr(null);
    try {
      const r = await api<{ duplicate: boolean }>("/api/payments", { method: "POST", body: { orderId, amount: amount.trim(), method, kind, paidAt, note, clientKey: keyRef.current } });
      try { localStorage.setItem(LAST_METHOD, method); } catch { /* ок */ }
      setOpen(false);
      toast.ok(r.duplicate ? t("orders.paySheet.etotPlatezhUzheZapisan") : t("orders.paySheet.zapisana", { kind: kind === "refund" ? t("orders.paySheet.vozvrat") : t("orders.common.oplata"), cents: eur(cents) }));
      router.refresh();
    } catch (x) { setErr(errorMessage(x)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return (
    <>
      <button className={className} onClick={openForm}>{label}</button>
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title={t("orders.common.prinyatOplatu")}
        footer={<><button type="button" className="btn-quiet" onClick={() => setOpen(false)} disabled={busy}>{t("common.common.otmena")}</button><button form={fid} className="btn-primary" disabled={busy}>{busy ? t("common.common.zapisyvayu") : kind === "refund" ? t("orders.paySheet.zapisatVozvrat") : t("common.common.prinyat")}</button></>}>
        <form id={fid} onSubmit={submit} className="space-y-3 pt-1">
          <label className="block"><span className="label">{t("common.common.summa2")}</span>
            <input className="input num text-lg" inputMode="decimal" autoComplete="off" data-autofocus value={amount} onChange={(e) => { setAmount(e.target.value); setOver(false); }} placeholder="120,50" aria-invalid={amount !== "" && cents === null} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label><span className="label">{t("orders.paySheet.sposob")}</span><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{PAY_METHODS().map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label><span className="label">{t("common.common.vid")}</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>{PAY_KINDS().map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          </div>
          <DateTimeField label={t("orders.paySheet.kogdaPoluchena")} value={paidAt} onChange={setPaidAt} />
          <label className="block"><span className="label">{t("common.common.kommentariy")}</span><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("orders.paySheet.naprimerPerevodSwedbank")} /></label>
          {kind === "refund" && <p className="text-xs text-muted">{t("orders.paySheet.vozvratVvoditsyaPolozhitelnoySummoy")}</p>}
          {overpay && <label className="flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm"><input type="checkbox" className="mt-1" checked={over} onChange={(e) => setOver(e.target.checked)} />{t("orders.paySheet.summaBolsheOstatkaVse", { balance: eur(Math.max(0, balance)) })}</label>}
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
        </form>
      </Sheet>
    </>
  );
}
