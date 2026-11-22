"use client";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";
import { DateTimeField } from "@/components/ui/date-time-field";
import { rigaLocalToIso, toRigaLocalInput } from "@/components/ui/datetime";
/** Дата `ГГГГ-ММ-ДД` ↔ поле «ДД.ММ.ГГГГ» (одно поле даты во всей панели, без американского формата браузера). */
const dayIso = (ymd: string) => (/^\d{4}-\d{2}-\d{2}$/.test(ymd) ? rigaLocalToIso(`${ymd}T12:00`) : null);
const isoDay = (iso: string | null) => (iso ? toRigaLocalInput(iso).slice(0, 10) : "");

import { invoiceTotals } from "@/lib/billing/totals";

type LineState = { title: string; qty: string; unit: string; price: string };
export type InvoiceFormInitial = {
  id?: string;
  vat: { mode: "included" | "excluded" | "off"; rate: number };
  lines: LineState[];
  discountPercent: string; language: "ru" | "lv" | "en"; note: string; dueDate: string;
  buyer: { name: string; regNo: string; vatNo: string; address: string };
};
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const num = (s: string) => Number(s.replace(",", ".").replace(/\s/g, ""));
const UNITS = ["шт", "м", "м²", "полотно", "комплект", "услуга", "сеанс"];

/**
 * Draft editor of an invoice (new or existing). Sums are previewed with the SAME functions as the server (`invoiceTotals`);
 * the server recomputes on save. For a new invoice the business and the client are chosen in the parent (`create`).
 */
export function InvoiceForm({ initial, create }: { initial: InvoiceFormInitial; create?: { business: "polar" | "homestory"; contactId: string } }) {
  const router = useRouter();
  const toast = useToast();
  const [lines, setLines] = useState<LineState[]>(initial.lines.length ? initial.lines : [{ title: "", qty: "1", unit: "шт", price: "" }]);
  const [discount, setDiscount] = useState(initial.discountPercent);
  const [language, setLanguage] = useState(initial.language);
  const [note, setNote] = useState(initial.note);
  const [dueDate, setDueDate] = useState(initial.dueDate);
  const [buyer, setBuyer] = useState(initial.buyer);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const lock = useRef(false);

  const parsed = lines.map((l) => ({ title: l.title.trim(), qty: num(l.qty), unit: l.unit, priceCents: parseMoney(l.price) }));
  const bad = parsed.findIndex((l, i) => (l.title || lines[i].price) && (!l.title || !(l.qty > 0) || l.priceCents === null || l.priceCents < 0));
  const t = useMemo(() => {
    const ok = parsed.filter((l) => l.title && l.qty > 0 && l.priceCents !== null && l.priceCents >= 0);
    const d = Number(discount.replace(",", "."));
    return invoiceTotals({ lines: ok.map((l) => ({ qty: l.qty, priceCents: l.priceCents! })), discountPercent: Number.isFinite(d) ? Math.min(100, Math.max(0, d)) : 0, vat: initial.vat });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, discount, initial.vat]);
  const set = (i: number, patch: Partial<LineState>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.current) return;
    if (bad >= 0) { setErr(`Позиция ${bad + 1}: проверьте название, количество и цену.`); return; }
    const body = {
      lines: parsed.filter((l) => l.title).map((l) => ({ title: l.title, qty: l.qty, unit: l.unit, price: l.priceCents! })),
      discountPercent: Number(discount.replace(",", ".")) || 0, language, note,
    };
    if (!body.lines.length) { setErr("Добавьте хотя бы одну позицию."); return; }
    lock.current = true; setBusy(true); setErr(null);
    try {
      if (create) {
        const r = await api<{ id: string }>("/api/money/invoices", { method: "POST", body: { from: "manual", ...create, ...body } });
        toast.ok("Черновик счёта создан");
        router.push(`/finance/invoices/${r.id}`);
      } else {
        await api(`/api/money/invoices/${initial.id}`, { method: "PATCH", body: { ...body, dueDate: dueDate || null, buyer } });
        toast.ok("Черновик сохранён");
        router.refresh();
      }
    } catch (x) { setErr(errorMessage(x)); }
    finally { lock.current = false; setBusy(false); }
  };

  return (
    <form onSubmit={save} className="space-y-5">
      <section className="card divide-y divide-line">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-[1fr_80px_100px_110px_auto] sm:items-end">
            <label className="col-span-2 sm:col-span-1"><span className="label">Позиция {i + 1}</span><input className="input" maxLength={200} value={l.title} onChange={(e) => set(i, { title: e.target.value })} placeholder="Например: Пошив штор" /></label>
            <label><span className="label">Кол-во</span><input className="input num" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></label>
            <label><span className="label">Ед.</span><select className="input" value={l.unit} onChange={(e) => set(i, { unit: e.target.value })}>{[...new Set([...UNITS, l.unit])].map((u) => <option key={u}>{u}</option>)}</select></label>
            <label><span className="label">Цена, €{initial.vat.mode === "included" ? " (с PVN)" : ""}</span><input className="input num" inputMode="decimal" value={l.price} onChange={(e) => set(i, { price: e.target.value })} placeholder="120,50" /></label>
            <button type="button" className="btn-quiet col-span-2 sm:col-span-1" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, k) => k !== i) : ls))} aria-label={`Убрать позицию ${i + 1}`}>Убрать</button>
          </div>
        ))}
        <div className="p-3"><button type="button" className="btn-ghost" onClick={() => setLines((ls) => [...ls, { title: "", qty: "1", unit: "шт", price: "" }])}>Добавить позицию</button></div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2">
        <label><span className="label">Скидка, %</span><input className="input num" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></label>
        <label><span className="label">Язык счёта</span><select className="input" value={language} onChange={(e) => setLanguage(e.target.value as "ru" | "lv" | "en")}><option value="ru">Русский</option><option value="lv">Latviešu</option><option value="en">English</option></select></label>
        {!create && <DateTimeField label="Оплатить до" dateOnly value={dayIso(dueDate)} onChange={(v) => setDueDate(isoDay(v))} />}
        <label className={create ? "sm:col-span-2" : ""}><span className="label">Примечание в счёте</span><input className="input" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      </section>

      {!create && (
        <section className="card p-3">
          <h3 className="mb-2 text-sm font-semibold">Плательщик</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label><span className="label">Имя или компания</span><input className="input" maxLength={200} value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} /></label>
            <label><span className="label">Адрес</span><input className="input" maxLength={300} value={buyer.address} onChange={(e) => setBuyer({ ...buyer, address: e.target.value })} /></label>
            <label><span className="label">Рег. номер (для компаний)</span><input className="input" maxLength={40} value={buyer.regNo} onChange={(e) => setBuyer({ ...buyer, regNo: e.target.value })} /></label>
            <label><span className="label">Номер PVN</span><input className="input" maxLength={40} value={buyer.vatNo} onChange={(e) => setBuyer({ ...buyer, vatNo: e.target.value })} /></label>
          </div>
        </section>
      )}

      <section className="card ml-auto max-w-sm space-y-1 p-4 text-sm" aria-label="Итог">
        {t.discount > 0 && <div className="flex justify-between text-muted"><span>Скидка</span><span className="num">−{eur(t.discount)}</span></div>}
        {initial.vat.mode !== "off" && <>
          <div className="flex justify-between text-muted"><span>Без PVN</span><span className="num">{eur(t.net)}</span></div>
          <div className="flex justify-between text-muted"><span>PVN {initial.vat.rate} %</span><span className="num">{eur(t.vat)}</span></div>
        </>}
        <div className="flex items-baseline justify-between border-t border-line pt-2 text-lg font-bold"><span>К оплате</span><span className="num">{eur(t.total)}</span></div>
        <p className="text-xs text-muted">Суммы и PVN считает система; при сохранении они пересчитываются на сервере.</p>
      </section>

      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      <div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={busy}>{busy ? "Сохраняю…" : create ? "Создать черновик" : "Сохранить черновик"}</button></div>
    </form>
  );
}
