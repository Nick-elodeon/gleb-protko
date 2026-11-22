"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";
import { DateTimeField } from "@/components/ui/date-time-field";
import { rigaLocalToIso, toRigaLocalInput } from "@/components/ui/datetime";
/** Дата `ГГГГ-ММ-ДД` ↔ поле «ДД.ММ.ГГГГ» (одно поле даты во всей панели, без американского формата браузера). */
const dayIso = (ymd: string) => (/^\d{4}-\d{2}-\d{2}$/.test(ymd) ? rigaLocalToIso(`${ymd}T12:00`) : null);
const isoDay = (iso: string | null) => (iso ? toRigaLocalInput(iso).slice(0, 10) : "");


type Cat = { key: string; label: string };
export type ExpenseFormInitial = {
  id?: string; business: "polar" | "homestory" | null; spentOn: string; amount: string; vat: string; supplier: string; category: string; method: string; note: string;
  suggestion?: { date?: string | null; amountCents?: number | null; vatCents?: number | null; supplier?: string | null; category?: string | null } | null;
  receiptUrl?: string | null; receiptIsImage?: boolean;
  /** A correction: amounts are shown positive, stored negative (wave 6B). */
  correction?: boolean;
};
const METHODS = [["card", "Карта"], ["cash", "Наличные"], ["transfer", "Перевод"], ["other", "Другое"]] as const;
const cents = (c: number | null | undefined) => (c == null ? "" : String(c / 100).replace(".", ","));

/**
 * Expense form: manual entry or confirmation of a draft made from a receipt. The AI proposal (if any) is only shown as a hint and can be
 * applied with one click; the person always confirms. Reading by AI needs BOTH explicit switches (consent + «no people / no health»).
 */
export function ExpenseForm({ initial, categories, businesses, aiReady }: { initial: ExpenseFormInitial; categories: Cat[]; businesses: ("polar" | "homestory")[]; aiReady: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = useState(initial);
  const [sug, setSug] = useState(initial.suggestion ?? null);
  const [consent, setConsent] = useState(false);
  const [attest, setAttest] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const lock = useRef(false);
  const key = useRef(crypto.randomUUID());
  const set = (p: Partial<ExpenseFormInitial>) => setF((x) => ({ ...x, ...p }));

  const run = async (name: string, fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(name); setErr(null);
    try { await fn(); } catch (x) { setErr(errorMessage(x)); } finally { lock.current = false; setBusy(null); }
  };
  const read = () => run("read", async () => {
    const r = await api<{ mode: "ai" | "manual"; suggestion?: NonNullable<typeof sug>; isReceipt?: boolean; reason?: string }>(`/api/money/expenses/${f.id}/read`, { method: "POST", body: { consent, attest } });
    if (r.mode === "manual") { setNote(r.reason ?? "Заполните поля вручную."); return; }
    setSug(r.suggestion ?? null);
    setNote(r.isReceipt === false ? "ИИ не уверен, что это чек. Проверьте поля вручную." : "ИИ предложил значения. Проверьте и подтвердите."); router.refresh();
  });
  const apply = () => { if (!sug) return; set({ spentOn: sug.date ?? f.spentOn, amount: sug.amountCents != null ? cents(sug.amountCents) : f.amount, vat: sug.vatCents != null ? cents(sug.vatCents) : f.vat, supplier: sug.supplier ?? f.supplier, category: sug.category && categories.some((c) => c.key === sug.category) ? sug.category : f.category }); };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const a = parseMoney(f.amount), v = f.vat.trim() ? parseMoney(f.vat) : 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.spentOn)) { setErr("Укажите дату расхода."); return; }
    if (a === null || a <= 0) { setErr("Введите сумму больше нуля, например 12,50"); return; }
    if (v === null || v < 0 || v > a) { setErr("PVN не может быть больше суммы."); return; }
    void run("save", async () => {
      const r = await api<{ status: string }>("/api/money/expenses", { method: "POST", body: { id: f.id ?? null, spentOn: f.spentOn, amount: f.amount.trim(), vat: f.vat.trim() || "0", supplier: f.supplier, category: f.category, business: f.business, method: f.method, note: f.note, correction: !!f.correction, clientKey: f.id ? null : key.current } });
      toast.ok(r.status === "needs_approval" ? "Расход ждёт решения владельца" : "Расход записан"); router.push("/finance/expenses"); router.refresh();
    });
  };
  const discard = () => run("del", async () => { await api(`/api/money/expenses/${f.id}/void`, { method: "POST", body: { reason: "Отменён" } }); toast.ok("Черновик удалён"); router.push("/finance/expenses"); router.refresh(); });

  return (
    <form onSubmit={save} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="space-y-4">
        {f.id && (
          <section className="card space-y-3 p-4" aria-label="Распознавание чека">
            <h2 className="font-semibold">Распознать чек ИИ (по желанию)</h2>
            {aiReady ? (
              <>
                <p className="text-sm text-muted">Фото уходит в ИИ, только если включены оба пункта. Расход записываете вы.</p>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>Разрешаю отправить это фото на распознавание</span></label>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={attest} onChange={(e) => setAttest(e.target.checked)} /><span>На фото нет людей и данных о здоровье, только чек</span></label>
                <button type="button" className="btn-ghost" disabled={!consent || !attest || !!busy} onClick={read}>{busy === "read" ? "Читаю чек…" : "Распознать"}</button>
              </>
            ) : <p className="text-sm text-muted">ИИ-распознавание не подключено: заполните поля вручную.</p>}
            {note && <p className="text-sm" role="status">{note}</p>}
            {sug && <div className="rounded-xl border border-line bg-stone/60 p-3 text-sm"><div className="font-semibold">Предложение ИИ</div>
              <div className="num">{sug.date ?? "—"} · {sug.amountCents != null ? fmtMoney(sug.amountCents, { decimals: "always" }) : "—"} · PVN {sug.vatCents != null ? fmtMoney(sug.vatCents, { decimals: "always" }) : "—"} · {sug.supplier ?? "—"} · {categories.find((c) => c.key === sug.category)?.label ?? sug.category ?? "—"}</div>
              <button type="button" className="btn-ghost mt-2" onClick={apply}>Подставить в форму</button></div>}
          </section>
        )}
        <section className="card grid gap-3 p-4 sm:grid-cols-2">
          <DateTimeField label="Дата" dateOnly required value={dayIso(f.spentOn)} onChange={(v) => set({ spentOn: isoDay(v) })} />
          <label><span className="label">Сумма, €</span><input className="input num" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="12,50" required /></label>
          <label><span className="label">в т.ч. PVN, €</span><input className="input num" inputMode="decimal" value={f.vat} onChange={(e) => set({ vat: e.target.value })} placeholder="0" /></label>
          <label><span className="label">Поставщик</span><input className="input" maxLength={120} value={f.supplier} onChange={(e) => set({ supplier: e.target.value })} /></label>
          <label><span className="label">Категория</span><select className="input" value={f.category} onChange={(e) => set({ category: e.target.value })}>{categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
          <label><span className="label">Способ оплаты</span><select className="input" value={f.method} onChange={(e) => set({ method: e.target.value })}>{METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label><span className="label">Бизнес</span><select className="input" value={f.business ?? ""} onChange={(e) => set({ business: (e.target.value || null) as ExpenseFormInitial["business"] })}>{businesses.length > 1 && <option value="">Общий</option>}{businesses.map((b) => <option key={b} value={b}>{b === "polar" ? "Polar Recovery Club" : "HomeStory Riga"}</option>)}</select></label>
          <label><span className="label">Заметка</span><input className="input" maxLength={1000} value={f.note} onChange={(e) => set({ note: e.target.value })} /></label>
          <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-1" checked={!!f.correction} onChange={(e) => set({ correction: e.target.checked })} /><span><b>Корректировка</b>: возврат или поправка закрытого месяца. Суммы положительные, дата сегодняшняя.</span></label>
        </section>
        {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
        <div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={!!busy}>{busy === "save" ? "Сохраняю…" : "Записать расход"}</button>{f.id && <button type="button" className="btn-quiet" onClick={discard} disabled={!!busy}>Удалить черновик</button>}</div>
      </div>
      {f.receiptUrl && (
        <aside className="card p-3" aria-label="Чек">
          <h2 className="mb-2 text-sm font-semibold">Файл чека</h2>
          {f.receiptIsImage ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={f.receiptUrl} alt="Фото чека" className="max-h-[60vh] w-full rounded-lg object-contain" /> : null}
          <a className="mt-2 inline-block text-sm font-semibold text-primary" href={f.receiptUrl} target="_blank" rel="noreferrer">Открыть файл</a>
        </aside>
      )}
    </form>
  );
}
