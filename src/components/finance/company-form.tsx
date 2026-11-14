"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { useDraft } from "@/components/orders/use-draft";

type Texts = Record<"ru" | "lv" | "en", { greeting: string; terms: string }>;
export type CompanyData = {
  company: { name: string; regNo: string; vatNo: string; address: string; phone: string; email: string; iban: string; bank: string; showBank: boolean };
  prepayPercent: number; quoteValidDays: number; quoteLinkGraceDays: number;
  vat: { mode: "included" | "excluded" | "off"; rate: number; showLine: boolean };
  reviewUrl: string; quoteTexts: Texts;
};
const LANGS = [["ru", "Русский"], ["lv", "Latviešu"], ["en", "English"]] as const;
const num = (s: string) => Number(s.replace(",", "."));

export function CompanyForm({ initial, canEdit }: { initial: CompanyData; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const draft = useDraft<CompanyData>("company");
  const [d, setD] = useState<CompanyData>(initial);
  const [saved, setSaved] = useState<CompanyData>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  useEffect(() => { if (!canEdit) return; const x = draft.load(); if (x && JSON.stringify(x) !== JSON.stringify(initial)) { setD(x); toast.show({ text: "Восстановлен несохранённый ввод", tone: "info" }); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { if (dirty) draft.save(d); }, [d, dirty, draft]);
  const co = (k: keyof CompanyData["company"], v: string | boolean) => setD({ ...d, company: { ...d.company, [k]: v } });
  const tx = (l: "ru" | "lv" | "en", k: "greeting" | "terms", v: string) => setD({ ...d, quoteTexts: { ...d.quoteTexts, [l]: { ...d.quoteTexts[l], [k]: v } } });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    for (const [n, label, lo, hi] of [[d.prepayPercent, "Предоплата", 0, 100], [d.vat.rate, "Ставка PVN", 0, 100], [d.quoteValidDays, "Срок действия КП", 1, 365]] as const) {
      if (!Number.isFinite(n) || n < lo || n > hi) { setErr(`${label}: число от ${lo} до ${hi}`); return; }
    }
    busyRef.current = true; setBusy(true); setErr(null);
    try {
      await api("/api/finance/company", { method: "PUT", body: { company: d.company, prepayPercent: d.prepayPercent, quoteValidDays: d.quoteValidDays, quoteLinkGraceDays: d.quoteLinkGraceDays, vat: d.vat, reviewUrl: d.reviewUrl, quoteTexts: d.quoteTexts } });
      setSaved(d); draft.clear(); toast.ok("Реквизиты сохранены"); router.refresh();
    } catch (x) { setErr(errorMessage(x)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const dis = !canEdit;
  return (
    <form onSubmit={submit} className="space-y-6">
      <section className="card grid gap-3 p-4 sm:grid-cols-2" aria-labelledby="c-req">
        <h2 id="c-req" className="h2 sm:col-span-2">Реквизиты HomeStory</h2>
        <label className="sm:col-span-2"><span className="label">Юридическое название</span><input className="input" disabled={dis} maxLength={120} value={d.company.name} onChange={(e) => co("name", e.target.value)} placeholder="SIA …" /></label>
        <label><span className="label">Регистрационный номер</span><input className="input num" disabled={dis} maxLength={40} value={d.company.regNo} onChange={(e) => co("regNo", e.target.value)} /></label>
        <label><span className="label">PVN номер</span><input className="input num" disabled={dis} maxLength={40} value={d.company.vatNo} onChange={(e) => co("vatNo", e.target.value)} placeholder="LV…" /></label>
        <label className="sm:col-span-2"><span className="label">Адрес</span><input className="input" disabled={dis} maxLength={200} value={d.company.address} onChange={(e) => co("address", e.target.value)} placeholder="Brīvības iela 148A-2, Rīga" /></label>
        <label><span className="label">Телефон</span><input className="input" inputMode="tel" disabled={dis} maxLength={40} value={d.company.phone} onChange={(e) => co("phone", e.target.value)} /></label>
        <label><span className="label">Почта</span><input className="input" inputMode="email" disabled={dis} maxLength={120} value={d.company.email} onChange={(e) => co("email", e.target.value)} /></label>
        <label><span className="label">IBAN</span><input className="input num" disabled={dis} maxLength={40} value={d.company.iban} onChange={(e) => co("iban", e.target.value)} /></label>
        <label><span className="label">Банк</span><input className="input" disabled={dis} maxLength={80} value={d.company.bank} onChange={(e) => co("bank", e.target.value)} /></label>
        <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-1" disabled={dis} checked={d.company.showBank} onChange={(e) => co("showBank", e.target.checked)} />Показывать банковские реквизиты в КП (IBAN и банк увидит каждый, у кого есть ссылка)</label>
      </section>

      <section className="card grid gap-3 p-4 sm:grid-cols-3" aria-labelledby="c-terms">
        <h2 id="c-terms" className="h2 sm:col-span-3">Условия КП</h2>
        <label><span className="label">Предоплата, %</span><input className="input num" inputMode="decimal" disabled={dis} value={String(d.prepayPercent).replace(".", ",")} onChange={(e) => setD({ ...d, prepayPercent: num(e.target.value) })} /></label>
        <label><span className="label">КП действует, дней</span><input className="input num" inputMode="numeric" disabled={dis} value={d.quoteValidDays} onChange={(e) => setD({ ...d, quoteValidDays: Math.round(num(e.target.value)) })} /></label>
        <label><span className="label">Ссылка живёт после срока, дней</span><input className="input num" inputMode="numeric" disabled={dis} value={d.quoteLinkGraceDays} onChange={(e) => setD({ ...d, quoteLinkGraceDays: Math.max(0, Math.round(num(e.target.value)) || 0) })} /></label>
        <p className="text-xs text-muted sm:col-span-3">Изменение действует на новые КП: уже отправленные не меняются.</p>
        <label><span className="label">Налог PVN</span>
          <select className="input" disabled={dis} value={d.vat.mode} onChange={(e) => setD({ ...d, vat: { ...d.vat, mode: e.target.value as CompanyData["vat"]["mode"] } })}>
            <option value="included">Цены включают PVN</option><option value="excluded">Цены без PVN (добавить сверху)</option><option value="off">Не считать PVN</option></select></label>
        <label><span className="label">Ставка, %</span><input className="input num" inputMode="decimal" disabled={dis || d.vat.mode === "off"} value={String(d.vat.rate).replace(".", ",")} onChange={(e) => setD({ ...d, vat: { ...d.vat, rate: num(e.target.value) } })} /></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={dis || d.vat.mode === "off"} checked={d.vat.showLine} onChange={(e) => setD({ ...d, vat: { ...d.vat, showLine: e.target.checked } })} />Показывать строку PVN в КП</label>
        <p className="text-xs text-warn sm:col-span-3">Смена режима PVN меняет итоги всех КП, которые клиенты ещё откроют по ссылке: меняйте только при смене налоговых правил.</p>
        <label className="sm:col-span-3"><span className="label">Ссылка на отзыв (Google)</span><input className="input" inputMode="url" disabled={dis} maxLength={300} value={d.reviewUrl} onChange={(e) => setD({ ...d, reviewUrl: e.target.value })} placeholder="https://g.page/r/…" /><span className="mt-1 block text-xs text-muted">Пока ссылка пуста, в сообщении «спасибо» её не будет.</span></label>
      </section>

      <section className="card p-4" aria-labelledby="c-texts">
        <h2 id="c-texts" className="h2 mb-1">Тексты КП</h2>
        <p className="mb-3 text-xs text-muted">Приветствие и условия на трёх языках. {"{имя}"} заменяется именем клиента. Язык выбирается в самом КП.</p>
        <div className="space-y-2">
          {LANGS.map(([l, name], i) => (
            <details key={l} open={i === 0} className="rounded-xl border border-line">
              <summary className="cursor-pointer px-3 py-2.5 text-sm font-semibold">{name}</summary>
              <div className="space-y-3 border-t border-line p-3">
                <label className="block"><span className="label">Приветствие</span><textarea rows={2} className="input" disabled={dis} maxLength={500} value={d.quoteTexts[l].greeting} onChange={(e) => tx(l, "greeting", e.target.value)} /></label>
                <label className="block"><span className="label">Условия</span><textarea rows={4} className="input" disabled={dis} maxLength={4000} value={d.quoteTexts[l].terms} onChange={(e) => tx(l, "terms", e.target.value)} /></label>
              </div>
            </details>
          ))}
        </div>
      </section>

      {err && <p role="alert" className="text-sm text-bad">{err}</p>}
      {canEdit ? <div className="flex items-center gap-3"><button className="btn-primary" disabled={busy || !dirty}>{busy ? "Сохраняю…" : "Сохранить"}</button><span className="text-sm text-muted">{dirty ? "Есть несохранённые изменения" : "Всё сохранено"}</span></div>
        : <p className="text-sm text-muted">Менять реквизиты может только владелец.</p>}
    </form>
  );
}
