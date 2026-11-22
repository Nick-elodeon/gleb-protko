"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { t as tl } from "@/i18n";
import { Icon } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { toRigaLocalInput, rigaLocalToIso } from "@/components/ui/datetime";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { parseMoney, fmtMoney } from "@/lib/money";

export type PassTypeOpt = { key: string; title: string; sessions: number; validDays: number; price: number | null };
type Found = { id: string; name: string; phone: string | null };

/** Дата через n дней по Риге (календарные дни, без сдвига часами: вечером прибавка в полдня давала лишний день). */
const inDays = (n: number) => { const [y, m, d] = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date()).split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const isoOf = (ymd: string) => rigaLocalToIso(`${ymd}T00:00`);

/** "Продать абонемент": contact is fixed (card) or chosen by search (list page). Payment goes through recordPayment on the server. */
export function SellPassButton({ types, contact, label = "Продать абонемент", className }: { types: PassTypeOpt[]; contact?: { id: string; name: string }; label?: string; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useRef("");
  const [who, setWho] = useState<{ id: string; name: string } | null>(contact ?? null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const first = types[0];
  const [typeKey, setTypeKey] = useState(first?.key ?? "");
  const [title, setTitle] = useState(first?.title ?? "");
  const [sessions, setSessions] = useState(first ? String(first.sessions) : "10");
  const [until, setUntil] = useState<string | null>(first ? isoOf(inDays(first.validDays)) : null);
  const [price, setPrice] = useState(first?.price ? String(first.price).replace(".", ",") : "");
  const [paid, setPaid] = useState(first?.price ? String(first.price).replace(".", ",") : "");
  const [method, setMethod] = useState<"cash" | "card" | "transfer">("cash");

  const openIt = () => { id.current = crypto.randomUUID(); setErr(null); setOpen(true); };
  useEffect(() => {
    if (who || q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(async () => {
      try { setFound((await api<{ contacts: Found[] }>(`/api/bookings/contacts?q=${encodeURIComponent(q.trim())}`)).contacts); } catch { setFound([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, who]);

  function pickType(k: string) {
    setTypeKey(k);
    const t = types.find((x) => x.key === k);
    if (t) { setTitle(t.title); setSessions(String(t.sessions)); setUntil(isoOf(inDays(t.validDays))); const p = t.price ? String(t.price).replace(".", ",") : ""; setPrice(p); setPaid(p); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!who) { setErr("Выберите клиента."); return; }
    const priceC = price.trim() ? parseMoney(price) : 0, paidC = paid.trim() ? parseMoney(paid) : 0;
    if (priceC === null || paidC === null || priceC < 0 || paidC < 0) { setErr("Сумма указана неверно: введите число, например 100 или 99,50."); return; }
    if (priceC && paidC && paidC > priceC) { setErr(tl("bookings.passes.paidOverPrice", { price: fmtMoney(priceC) })); return; }
    const n = sessions.trim() ? Number(sessions) : null;
    setBusy(true); setErr(null);
    try {
      await api("/api/passes", { method: "POST", body: {
        id: id.current, contactId: who.id, typeKey: typeKey || undefined, title: title.trim(), sessions: n,
        validUntil: until ? toRigaLocalInput(until).slice(0, 10) : null, priceCents: priceC, paidCents: paidC, method,
      } });
      toast.ok(paidC > 0 ? "Абонемент продан, платёж записан" : "Абонемент оформлен, оплата не внесена");
      setOpen(false); router.refresh();
    } catch (er) { setErr(errorMessage(er)); } finally { setBusy(false); }
  }

  return (
    <>
      <button type="button" className={className ?? "btn-primary"} onClick={openIt}><Icon name="plus" className="h-4 w-4" />{label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Продажа абонемента" persistent
        footer={<><button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Отмена</button><button type="submit" form="sell-pass" className="btn-primary" disabled={busy}>{busy ? "Оформляю…" : paid.trim() && parseMoney(paid) ? `Продать и принять ${fmtMoney(parseMoney(paid) ?? 0)}` : "Оформить без оплаты"}</button></>}>
        <form id="sell-pass" onSubmit={submit} className="space-y-4" noValidate>
          <div>
            <span className="label">Клиент</span>
            {who ? <div className="flex items-center gap-2 rounded-xl border border-line bg-stone/60 px-3 py-2"><span className="flex-1 truncate font-semibold">{who.name || "Без имени"}</span>{!contact && <button type="button" className="btn-quiet" onClick={() => setWho(null)}>Другой</button>}</div> : (
              <div><input className="input" placeholder="Имя или телефон" aria-label="Поиск клиента" value={q} onChange={(e) => setQ(e.target.value)} data-autofocus />
                {found.length > 0 && <ul className="mt-2 divide-y divide-line rounded-xl border border-line">{found.map((c) => <li key={c.id}><button type="button" className="row-link w-full text-left" onClick={() => { setWho({ id: c.id, name: c.name }); setFound([]); }}><span className="flex-1 truncate text-sm font-semibold">{c.name || "Без имени"}</span><span className="num text-xs text-muted">{c.phone}</span></button></li>)}</ul>}
                <p className="mt-1 text-xs text-muted">Нового клиента сначала заведите в разделе «Клиенты».</p></div>
            )}
          </div>
          {types.length > 0 && <div><label className="label" htmlFor="sp-type">Тип пакета</label>
            <select id="sp-type" className="input" value={typeKey} onChange={(e) => pickType(e.target.value)}>{types.map((t) => <option key={t.key} value={t.key}>{t.title}</option>)}<option value="">Другой (задать вручную)</option></select></div>}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2"><label className="label" htmlFor="sp-title">Название</label><input id="sp-title" className="input" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
            <div><label className="label" htmlFor="sp-n">Сеансов (пусто = безлимит)</label><input id="sp-n" className="input num" inputMode="numeric" value={sessions} onChange={(e) => setSessions(e.target.value.replace(/\D/g, ""))} /></div>
            <DateTimeField dateOnly label="Действует до" value={until} onChange={setUntil} />
            <div><label className="label" htmlFor="sp-price">Цена, €</label><input id="sp-price" className="input num" inputMode="decimal" value={price} onFocus={(e) => e.target.select()} onChange={(e) => { setPrice(e.target.value); setPaid(e.target.value); }} placeholder="не указана" /></div>
            <div><label className="label" htmlFor="sp-paid">Принято сейчас, €</label><input id="sp-paid" className="input num" inputMode="decimal" value={paid} onFocus={(e) => e.target.select()} onChange={(e) => setPaid(e.target.value)} placeholder="0 — оплатит позже" /></div>
            <div><label className="label" htmlFor="sp-m">Способ оплаты</label><select id="sp-m" className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}><option value="cash">Наличные</option><option value="card">Карта</option><option value="transfer">Перевод</option></select></div>
          </div>
          {err && <p ref={(el) => el?.scrollIntoView({ block: "nearest" })} role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm font-semibold text-bad">{err}</p>}
        </form>
      </Dialog>
    </>
  );
}
