"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";

export type MoneySettingsInitial = {
  seller: Record<"name" | "regNo" | "vatNo" | "address" | "phone" | "email" | "iban" | "bank", string>;
  vat: { mode: "included" | "excluded" | "off"; rate: number };
  invoice: { seriesPolar: string; seriesHomestory: string; dueDays: number; footer: string };
  categories: { key: string; label: string }[];
};
const SELLER: [keyof MoneySettingsInitial["seller"], string][] = [["name", "Название компании"], ["regNo", "Рег. номер"], ["vatNo", "Номер PVN"], ["address", "Юридический адрес"], ["phone", "Телефон"], ["email", "Email для счетов"], ["iban", "IBAN"], ["bank", "Банк"]];

export function MoneySettingsForm({ initial }: { initial: MoneySettingsInitial }) {
  const router = useRouter();
  const toast = useToast();
  const [seller, setSeller] = useState(initial.seller);
  const [vat, setVat] = useState({ mode: initial.vat.mode, rate: String(initial.vat.rate) });
  const [inv, setInv] = useState({ ...initial.invoice, dueDays: String(initial.invoice.dueDays) });
  const [cats, setCats] = useState(initial.categories);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.current) return;
    lock.current = true; setBusy(true); setErr(null);
    try {
      await api("/api/money/settings", { method: "PUT", body: { seller, vat: { mode: vat.mode, rate: Number(vat.rate.replace(",", ".")) }, invoice: { ...inv, dueDays: Number(inv.dueDays) }, categories: cats } });
      toast.ok("Настройки сохранены"); router.refresh();
    } catch (x) { setErr(errorMessage(x)); } finally { lock.current = false; setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-6">
      <section className="card p-4"><h2 className="mb-3 font-semibold">Реквизиты продавца в счетах</h2>
        <div className="grid gap-3 sm:grid-cols-2">{SELLER.map(([k, l]) => <label key={k}><span className="label">{l}</span><input className="input" maxLength={300} value={seller[k]} onChange={(e) => setSeller({ ...seller, [k]: e.target.value })} /></label>)}</div>
      </section>
      <section className="card p-4"><h2 className="mb-3 font-semibold">PVN и нумерация</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label><span className="label">Режим PVN по умолчанию</span><select className="input" value={vat.mode} onChange={(e) => setVat({ ...vat, mode: e.target.value as "included" | "excluded" | "off" })}><option value="included">Цены с PVN</option><option value="excluded">Цены без PVN (PVN сверху)</option><option value="off">Без PVN</option></select></label>
          <label><span className="label">Ставка, %</span><input className="input num" inputMode="decimal" value={vat.rate} onChange={(e) => setVat({ ...vat, rate: e.target.value })} /></label>
          <label><span className="label">Серия Polar Recovery</span><input className="input" maxLength={6} value={inv.seriesPolar} onChange={(e) => setInv({ ...inv, seriesPolar: e.target.value })} /></label>
          <label><span className="label">Серия HomeStory</span><input className="input" maxLength={6} value={inv.seriesHomestory} onChange={(e) => setInv({ ...inv, seriesHomestory: e.target.value })} /></label>
          <label><span className="label">Срок оплаты, дней</span><input className="input num" inputMode="numeric" value={inv.dueDays} onChange={(e) => setInv({ ...inv, dueDays: e.target.value })} /></label>
          <label><span className="label">Текст внизу счёта</span><input className="input" maxLength={500} value={inv.footer} onChange={(e) => setInv({ ...inv, footer: e.target.value })} /></label>
        </div>
        <p className="mt-2 text-xs text-muted">Номер вида «PR-2026-0001» присваивается при выставлении, без пропусков. Смена серии действует только на новые счета.</p>
      </section>
      <section className="card p-4"><h2 className="mb-3 font-semibold">Категории расходов</h2>
        <ul className="space-y-2">{cats.map((c, i) => (
          <li key={i} className="flex flex-wrap gap-2">
            <input className="input w-36" aria-label="Ключ" value={c.key} onChange={(e) => setCats(cats.map((x, k) => k === i ? { ...x, key: e.target.value } : x))} />
            <input className="input min-w-0 flex-1" aria-label="Название" value={c.label} onChange={(e) => setCats(cats.map((x, k) => k === i ? { ...x, label: e.target.value } : x))} />
            <button type="button" className="btn-quiet" onClick={() => setCats(cats.length > 1 ? cats.filter((_, k) => k !== i) : cats)}>Убрать</button>
          </li>))}</ul>
        <button type="button" className="btn-ghost mt-3" onClick={() => setCats([...cats, { key: "", label: "" }])}>Добавить категорию</button>
      </section>
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      <button className="btn-primary" disabled={busy}>{busy ? "Сохраняю…" : "Сохранить"}</button>
    </form>
  );
}
