"use client";
import { FilePick } from "@/components/ui/file-pick";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { send } from "./api";

type Biz = "polar" | "homestory";
const NAMES: Record<Biz, string> = { polar: "Polar", homestory: "HomeStory" };
const FIELDS: [string, string, string][] = [
  ["date", "Дата", "2026-11-14"], ["campaign", "Кампания", "Весенний набор"], ["ad", "Объявление", "Видео 1"],
  ["spend", "Расход", "12.50"], ["impressions", "Показы", "3400"], ["clicks", "Клики", "61"], ["leads", "Заявки", "2"], ["purchases", "Покупки", "0"],
];

/** Импорт CSV из Ads Manager и ручной ввод одной строки. Токен Meta не нужен. */
export function AdsImport({ businesses }: { businesses: Biz[] }) {
  const router = useRouter();
  const [biz, setBiz] = useState<string>(businesses.length === 1 ? businesses[0] : "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; details?: string[] } | null>(null);
  const [row, setRow] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<"csv" | "row">("csv");

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (!(fd.get("file") instanceof File) || !(fd.get("file") as File).size) { setMsg({ ok: false, text: "Выберите файл CSV." }); return; }
    fd.set("business", biz);
    setBusy(true); setMsg(null);
    const r = await send<{ inserted: number; updated: number; total: number; conflicts?: number; issues: { line: number; problem: string }[]; skipped: number }>("/api/ads/import", fd);
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setMsg({ ok: true, text: `Загружено строк: ${r.data.total} (новых ${r.data.inserted}, обновлено ${r.data.updated}).${r.data.skipped ? ` Пропущено: ${r.data.skipped}.` : ""}${r.data.conflicts ? ` Не записано ${r.data.conflicts}: эти объявления уже относятся к другому бренду.` : ""}`, details: r.data.issues.map((i) => `Строка ${i.line}: ${i.problem}`) });
    router.refresh();
  }
  async function addRow(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await send("/api/ads/import", { business: biz || null, row });
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setMsg({ ok: true, text: "Строка сохранена." }); setRow({}); router.refresh();
  }
  const select = (
    <label className="block text-sm"><span className="mb-1 block text-muted">Бренд</span>
      <select value={biz} onChange={(e) => setBiz(e.target.value)} className="input w-full" aria-label="Бренд">
        {businesses.length > 1 && <option value="">Не распределён (видят только владельцы обоих брендов)</option>}
        {businesses.map((b) => <option key={b} value={b}>{NAMES[b]}</option>)}
      </select></label>
  );
  return (
    <section className="card mb-8 p-4" aria-labelledby="ads-import">
      <h2 id="ads-import" className="text-lg font-semibold">Загрузить данные без токена</h2>
      <p className="mt-1 text-sm text-muted">Выгрузите отчёт из Ads Manager (Отчёты → Экспорт → CSV) и загрузите здесь. Повторная загрузка того же периода обновит строки, а не удвоит их.</p>
      <div className="mt-3 flex gap-2" role="tablist">
        {([["csv", "Файл CSV"], ["row", "Одна строка вручную"]] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={mode === k ? "btn btn-primary" : "btn"}>{l}</button>
        ))}
      </div>
      {mode === "csv" ? (
        <form onSubmit={upload} className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          {select}
          <div className="block text-sm"><span className="mb-1 block text-muted">Файл (до 5 МБ)</span><FilePick name="file" accept=".csv,text/csv" aria-label="Файл CSV" /></div>
          <button className="btn btn-primary" disabled={busy}>{busy ? "Загружаем…" : "Загрузить"}</button>
        </form>
      ) : (
        <form onSubmit={addRow} className="mt-3 space-y-3">
          {select}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {FIELDS.map(([k, l, ph]) => (
              <label key={k} className="block text-sm"><span className="mb-1 block text-muted">{l}</span><input className="input w-full" placeholder={ph} value={row[k] ?? ""} onChange={(e) => setRow({ ...row, [k]: e.target.value })} inputMode={k === "date" || k === "campaign" || k === "ad" ? "text" : "decimal"} /></label>
            ))}
          </div>
          <button className="btn btn-primary" disabled={busy}>{busy ? "Сохраняем…" : "Сохранить строку"}</button>
        </form>
      )}
      {msg && <div role={msg.ok ? "status" : "alert"} className={`mt-3 text-sm ${msg.ok ? "text-ok-text" : "text-bad-text"}`}>{msg.text}{msg.details?.length ? <ul className="mt-1 list-disc pl-5 text-muted">{msg.details.slice(0, 5).map((d) => <li key={d}>{d}</li>)}</ul> : null}</div>}
    </section>
  );
}
