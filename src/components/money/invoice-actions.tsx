"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Sheet } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
type Props = { id: string; status: string; kind: string; remainingCents: number; canSend: boolean };

/** Actions of an invoice card by status: issue, send, link, mark paid, payment link, void (credit note), delete a draft. */
export function InvoiceActions({ id, status, kind, remainingCents, canSend }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [sheet, setSheet] = useState<null | "paid" | "void">(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("transfer");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const lock = useRef(false);
  const key = useRef("");

  const run = async (name: string, fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(name); setErr(null);
    try { await fn(); } catch (x) { const m = errorMessage(x); setErr(m); toast.error(x); } finally { lock.current = false; setBusy(null); }
  };
  const post = <T,>(path: string, body?: unknown) => api<T>(`/api/money/invoices/${id}/${path}`, { method: "POST", body: body ?? {} });

  const issue = () => run("issue", async () => {
    const r = await post<{ number: string; warning: string | null }>("issue");
    toast.ok(`Счёт ${r.number} выставлен` + (r.warning ? `. ${r.warning}` : "")); router.refresh();
  });
  const send = () => run("send", async () => {
    const r = await post<{ status: string }>("send");
    toast.ok(r.status === "sent" ? "Сообщение клиенту подготовлено" : "Отправка ждёт решения владельца"); router.refresh();
  });
  const copy = () => run("copy", async () => {
    const r = await post<{ url: string }>("link");
    try { await navigator.clipboard.writeText(r.url); toast.ok("Новая ссылка скопирована (прежняя закрыта)"); } catch { setErr(`Скопируйте ссылку вручную: ${r.url}`); }
  });
  const paylink = () => run("paylink", async () => {
    const r = await post<{ url: string }>("paylink");
    try { await navigator.clipboard.writeText(r.url); } catch { /* буфер недоступен */ }
    toast.ok("Платёжная ссылка создана и скопирована"); router.refresh();
  });
  const openPaid = () => { key.current = crypto.randomUUID(); setAmount(String(remainingCents / 100).replace(".", ",")); setErr(null); setSheet("paid"); };
  const submitPaid = (e: React.FormEvent) => {
    e.preventDefault();
    const c = parseMoney(amount);
    if (c === null || c <= 0) { setErr("Введите сумму больше нуля, например 120,50"); return; }
    void run("paid", async () => {
      const r = await post<{ duplicate: boolean }>("paid", { amount: amount.trim(), method, clientKey: key.current });
      setSheet(null); toast.ok(r.duplicate ? "Этот платёж уже записан" : `Оплата ${eur(c)} записана`); router.refresh();
    });
  };
  const submitVoid = (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 2) { setErr("Укажите причину сторно."); return; }
    void run("void", async () => {
      const r = await post<{ creditId: string; creditNumber: string }>("void", { reason });
      setSheet(null); toast.ok(`Создано сторно ${r.creditNumber}`); router.push(`/finance/invoices/${r.creditId}`);
    });
  };
  const del = () => run("del", async () => {
    await api(`/api/money/invoices/${id}`, { method: "DELETE" }); toast.ok("Черновик удалён"); router.push("/finance/invoices");
  });

  const live = kind === "invoice" && (status === "issued" || status === "partial");
  return (
    <div className="flex flex-wrap items-center gap-2" data-invoice-actions>
      {status === "draft" && <button className="btn-primary" onClick={issue} disabled={!!busy}>{busy === "issue" ? "Выставляю…" : "Выставить счёт"}</button>}
      {status === "draft" && <button className="btn-ghost" onClick={del} disabled={!!busy}>Удалить черновик</button>}
      {status !== "draft" && <a className="btn-ghost" href={`/api/money/invoices/${id}/pdf`} target="_blank" rel="noreferrer">PDF</a>}
      {live && canSend && <button className="btn-primary" onClick={send} disabled={!!busy}>Отправить клиенту</button>}
      {live && <button className="btn-ghost" onClick={copy} disabled={!!busy}>Скопировать ссылку</button>}
      {live && <button className="btn-ghost" onClick={openPaid} disabled={!!busy}>Отметить оплачено</button>}
      {live && <button className="btn-ghost" onClick={paylink} disabled={!!busy}>Платёжная ссылка</button>}
      {kind === "invoice" && status !== "draft" && status !== "void" && status !== "paid" && <button className="btn-quiet text-bad-text" onClick={() => { setReason(""); setErr(null); setSheet("void"); }} disabled={!!busy}>Сторно</button>}
      {err && sheet === null && <p role="alert" className="basis-full text-sm text-bad-text">{err}</p>}

      <Sheet open={sheet === "paid"} onClose={() => setSheet(null)} title="Отметить оплачено">
        <form onSubmit={submitPaid} className="space-y-3">
          <label className="block"><span className="label">Сумма, €</span><input className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
          <label className="block"><span className="label">Способ</span><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="transfer">Перевод</option><option value="cash">Наличные</option><option value="card">Карта</option><option value="other">Другое</option></select></label>
          <p className="text-xs text-muted">Остаток по счёту: {eur(remainingCents)}. Платёж попадёт в журнал платежей.</p>
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          <button className="btn-primary w-full" disabled={!!busy}>{busy === "paid" ? "Записываю…" : "Записать оплату"}</button>
        </form>
      </Sheet>
      <Sheet open={sheet === "void"} onClose={() => setSheet(null)} title="Сторно счёта">
        <form onSubmit={submitVoid} className="space-y-3">
          <p className="text-sm text-muted">Счёт не удаляется: создаётся сторно-документ со своим номером, ссылка клиента закрывается. Если по счёту есть оплаты, сначала отмените платежи.</p>
          <label className="block"><span className="label">Причина</span><input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          <button className="btn-primary w-full" disabled={!!busy}>{busy === "void" ? "Создаю…" : "Создать сторно"}</button>
        </form>
      </Sheet>
    </div>
  );
}
