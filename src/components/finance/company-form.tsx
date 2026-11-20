"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { useDraft } from "@/components/orders/use-draft";
import clsx from "clsx";

type Texts = Record<"ru" | "lv" | "en", { greeting: string; terms: string }>;
export type CompanyData = {
  company: { name: string; regNo: string; vatNo: string; address: string; phone: string; email: string; iban: string; bank: string; showBank: boolean };
  prepayPercent: number; quoteValidDays: number; quoteLinkGraceDays: number;
  vat: { mode: "included" | "excluded" | "off"; rate: number; showLine: boolean };
  reviewUrl: string; quoteTexts: Texts;
};
const LANGS = [["ru", "Русский"], ["lv", "Latviešu"], ["en", "English"]] as const;
const num = (s: string) => Number(s.replace(",", "."));

const TABS = [["company", "Компания"], ["terms", "Условия"], ["texts", "Тексты"]] as const;

export function CompanyForm({ initial, canEdit, previewHref }: { initial: CompanyData; canEdit: boolean; previewHref?: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const draft = useDraft<CompanyData>("company");
  const [d, setD] = useState<CompanyData>(initial);
  const [saved, setSaved] = useState<CompanyData>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("company");
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  useEffect(() => { if (!canEdit) return; const x = draft.load(); if (x && JSON.stringify(x) !== JSON.stringify(initial)) { setD(x); toast.show({ text: "Восстановлен несохранённый ввод", tone: "info" }); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { if (dirty) draft.save(d); }, [d, dirty, draft]);
  const co = (k: keyof CompanyData["company"], v: string | boolean) => setD({ ...d, company: { ...d.company, [k]: v } });
  const tx = (l: "ru" | "lv" | "en", k: "greeting" | "terms", v: string) => setD({ ...d, quoteTexts: { ...d.quoteTexts, [l]: { ...d.quoteTexts[l], [k]: v } } });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    for (const [n, label, lo, hi] of [[d.prepayPercent, "Предоплата", 0, 100], [d.vat.rate, "Ставка НДС", 0, 100], [d.quoteValidDays, "Срок действия КП", 1, 365]] as const) {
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
  const need: [string, boolean][] = [["название", !!d.company.name.trim()], ["адрес", !!d.company.address.trim()], ["телефон", !!d.company.phone.trim()], ["почта", !!d.company.email.trim()]];
  const doneN = need.filter(([, ok]) => ok).length;
  return (
    <form onSubmit={submit} className="space-y-6 pb-4">
      <div className={clsx("rounded-xl border px-4 py-3 text-sm", doneN === 4 ? "border-ok/30 bg-ok/[0.05]" : "border-warn/30 bg-warn/[0.06]")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">{doneN === 4 ? "Данные компании для КП заполнены" : `Заполните 4 поля для КП: ${doneN} из 4`}</span>
          {previewHref && <a href={previewHref} target="_blank" rel="noopener noreferrer" className="btn-ghost min-h-[44px]">Показать, как увидит клиент</a>}
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">{need.map(([n, ok]) => <li key={n} className={ok ? "text-ok-text" : "text-warn-text"}>{ok ? "✓" : "○"} {n}</li>)}</ul>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-label="Заполнено" aria-valuemin={0} aria-valuemax={4} aria-valuenow={doneN}><div className="h-full bg-primary" style={{ width: `${doneN * 25}%` }} /></div>
      </div>
      <div role="tablist" aria-label="Разделы реквизитов" className="flex gap-1 rounded-xl bg-stone-2 p-1">
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" id={`ct-${k}`} aria-selected={tab === k} aria-controls={`cp-${k}`} onClick={() => setTab(k)} className={clsx("min-h-[44px] flex-1 rounded-lg px-3 text-sm font-semibold", tab === k ? "bg-white shadow-sm" : "text-muted")}>{l}</button>)}
      </div>
      <section className="card grid gap-3 p-4 sm:grid-cols-2" aria-labelledby="c-req" id="cp-company" role="tabpanel" hidden={tab !== "company"}>
        <h2 id="c-req" className="h2 sm:col-span-2">Реквизиты HomeStory</h2>
        <label className="sm:col-span-2"><span className="label">Юридическое название</span><input className="input" disabled={dis} maxLength={120} value={d.company.name} onChange={(e) => co("name", e.target.value)} placeholder="SIA …" /></label>
        <label><span className="label">Регистрационный номер</span><input className="input num" disabled={dis} maxLength={40} value={d.company.regNo} onChange={(e) => co("regNo", e.target.value)} /></label>
        <label><span className="label">Номер плательщика PVN</span><input className="input num" disabled={dis} maxLength={40} value={d.company.vatNo} onChange={(e) => co("vatNo", e.target.value)} placeholder="LV…" /></label>
        <label className="sm:col-span-2"><span className="label">Адрес</span><input className="input" disabled={dis} maxLength={200} value={d.company.address} onChange={(e) => co("address", e.target.value)} placeholder="Brīvības iela 148A-2, Rīga" /></label>
        <label><span className="label">Телефон</span><input className="input" inputMode="tel" disabled={dis} maxLength={40} value={d.company.phone} onChange={(e) => co("phone", e.target.value)} /></label>
        <label><span className="label">Почта</span><input className="input" inputMode="email" disabled={dis} maxLength={120} value={d.company.email} onChange={(e) => co("email", e.target.value)} /></label>
        <label><span className="label">Номер счёта (IBAN)</span><input className="input num" disabled={dis} maxLength={40} value={d.company.iban} onChange={(e) => co("iban", e.target.value)} /></label>
        <label><span className="label">Банк</span><input className="input" disabled={dis} maxLength={80} value={d.company.bank} onChange={(e) => co("bank", e.target.value)} /></label>
        <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-1" disabled={dis} checked={d.company.showBank} onChange={(e) => co("showBank", e.target.checked)} />Показывать банковские реквизиты в КП (IBAN и банк увидит каждый, у кого есть ссылка)</label>
      </section>

      <section className="card grid gap-3 p-4 sm:grid-cols-3" aria-labelledby="c-terms" id="cp-terms" role="tabpanel" hidden={tab !== "terms"}>
        <h2 id="c-terms" className="h2 sm:col-span-3">Условия КП</h2>
        <label><span className="label">Предоплата, %</span><input className="input num" inputMode="decimal" disabled={dis} value={String(d.prepayPercent).replace(".", ",")} onChange={(e) => setD({ ...d, prepayPercent: num(e.target.value) })} /></label>
        <label><span className="label">КП действует, дней</span><input className="input num" inputMode="numeric" disabled={dis} value={d.quoteValidDays} onChange={(e) => setD({ ...d, quoteValidDays: Math.round(num(e.target.value)) })} /></label>
        <label><span className="label">Ссылка живёт после срока, дней</span><input className="input num" inputMode="numeric" disabled={dis} value={d.quoteLinkGraceDays} onChange={(e) => setD({ ...d, quoteLinkGraceDays: Math.max(0, Math.round(num(e.target.value)) || 0) })} /></label>
        <p className="text-xs text-muted sm:col-span-3">Изменение действует на новые КП: уже отправленные не меняются.</p>
        <label><span className="label">НДС (PVN)</span>
          <select className="input" disabled={dis} value={d.vat.mode} onChange={(e) => setD({ ...d, vat: { ...d.vat, mode: e.target.value as CompanyData["vat"]["mode"] } })}>
            <option value="included">Цены включают НДС</option><option value="excluded">Цены без НДС (добавить сверху)</option><option value="off">Не считать НДС</option></select></label>
        <label><span className="label">Ставка, %</span><input className="input num" inputMode="decimal" disabled={dis || d.vat.mode === "off"} value={String(d.vat.rate).replace(".", ",")} onChange={(e) => setD({ ...d, vat: { ...d.vat, rate: num(e.target.value) } })} /></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={dis || d.vat.mode === "off"} checked={d.vat.showLine} onChange={(e) => setD({ ...d, vat: { ...d.vat, showLine: e.target.checked } })} />Показывать строку НДС (PVN) в КП</label>
        <p className="text-xs text-warn-text sm:col-span-3">Смена режима НДС меняет итоги всех КП, которые клиенты ещё откроют по ссылке: меняйте только при смене налоговых правил.</p>
        <label className="sm:col-span-3"><span className="label">Ссылка на отзыв (Google)</span><input className="input" inputMode="url" disabled={dis} maxLength={300} value={d.reviewUrl} onChange={(e) => setD({ ...d, reviewUrl: e.target.value })} placeholder="https://g.page/r/…" /><span className="mt-1 block text-xs text-muted">Пока ссылка пуста, в сообщении «спасибо» её не будет.</span></label>
      </section>

      <section className="card p-4" aria-labelledby="c-texts" id="cp-texts" role="tabpanel" hidden={tab !== "texts"}>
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

      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      {canEdit ? <div className="sticky bottom-[72px] z-10 -mx-4 flex items-center gap-3 border-t border-line bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,.04)] backdrop-blur lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none"><button className="btn-primary min-h-[44px]" disabled={busy || !dirty}>{busy ? "Сохраняю…" : "Сохранить"}</button><span className="text-sm text-muted">{dirty ? "Есть несохранённые изменения" : "Ничего менять не нужно"}</span></div>
        : <p className="text-sm text-muted">Менять реквизиты может только владелец.</p>}
    </form>
  );
}
