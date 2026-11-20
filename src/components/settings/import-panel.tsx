"use client";
import { useRef, useState } from "react";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";

type Report = {
  committed: boolean; total: number; created: number; updated: number; skipped: number; tag: string; errorCount: number; errorsCsv: string | null; unmapped: string[];
  errors: { line: number; reason: string }[]; sample: { line: number; name: string; phone: string | null; email: string | null; consent: boolean }[];
};

/** Contacts import: choose a file, see a preview with nothing written, then confirm. */
export function ImportPanel() {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [file, setFile] = useState<File | null>(null);
  const [business, setBusiness] = useState<"polar" | "homestory">("polar");
  const [consent, setConsent] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const send = (mode: "preview" | "commit") => run(async () => {
    if (!file) return;
    try {
      const fd = new FormData();
      fd.set("file", file); fd.set("business", business); fd.set("mode", mode); if (consent) fd.set("importConsent", "1");
      const r = await request<Report>("/api/import/contacts", { method: "POST", body: fd });
      setRep(r ?? null);
      if (mode === "commit") { toast.ok(`Импорт завершён: новых ${r?.created ?? 0}, обновлено ${r?.updated ?? 0}`); setFile(null); }
    } catch (x) { toast.error(x, "Не удалось прочитать файл"); }
  });
  const dl = (csv: string) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" })); a.download = "ошибки-импорта.csv"; a.click(); URL.revokeObjectURL(a.href); };
  return (
    <div className="card space-y-4 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div><span className="label">Файл CSV (в Excel: «Сохранить как → CSV UTF-8»)</span>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-label="Файл CSV" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRep(null); }} />
          <div className="flex items-center gap-3"><button type="button" className="btn-ghost min-h-[44px] shrink-0" onClick={() => fileRef.current?.click()}>Выбрать файл</button><span className="min-w-0 truncate text-sm text-muted">{file ? file.name : "Файл не выбран"}</span></div></div>
        <label><span className="label">Бизнес</span><select className="input" value={business} onChange={(e) => { setBusiness(e.target.value as "polar"); setRep(null); }}><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
      </div>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 accent-[rgb(var(--accent))]" checked={consent} onChange={(e) => { setConsent(e.target.checked); setRep(null); }} />
        <span>Отметить согласие на рассылки, если оно указано в файле. Включайте, только если клиенты действительно разрешили вам писать. Без этой галочки согласие не импортируется.</span></label>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost min-h-[44px]" disabled={!file || busy} onClick={() => send("preview")}>{busy ? "Читаю…" : "Проверить файл"}</button>
        {rep && !rep.committed && <button className="btn-primary min-h-[44px]" disabled={busy || rep.created + rep.updated === 0} onClick={() => send("commit")}>Импортировать {rep.created + rep.updated}</button>}
      </div>
      {rep && (
        <div className="space-y-2 text-sm" aria-live="polite">
          <p><b>{rep.committed ? "Готово" : "Предпросмотр, ничего не записано"}:</b> строк {rep.total}, новых {rep.created}, обновится {rep.updated}, пропущено {rep.skipped}, с ошибками {rep.errorCount}. Метка: <span className="num">{rep.tag}</span>.</p>
          {rep.unmapped.length > 0 && <p className="text-muted">Не распознаны столбцы: {rep.unmapped.join(", ")}.</p>}
          {rep.errors.length > 0 && <ul className="list-disc pl-5 text-bad-text">{rep.errors.slice(0, 8).map((e) => <li key={e.line}>Строка {e.line}: {e.reason}</li>)}</ul>}
          {rep.errorsCsv && <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-primary" onClick={() => dl(rep.errorsCsv!)}>Скачать строки с ошибками</button>}
          {!rep.committed && rep.sample.length > 0 && <table className="w-full text-xs"><thead><tr className="text-left text-muted"><th>Строка</th><th>Имя</th><th>Телефон</th><th>Почта</th><th>Согласие</th></tr></thead>
            <tbody>{rep.sample.map((r) => <tr key={r.line}><td className="num">{r.line}</td><td>{r.name}</td><td className="num">{r.phone}</td><td>{r.email}</td><td>{r.consent && consent ? "да" : "нет"}</td></tr>)}</tbody></table>}
        </div>
      )}
    </div>
  );
}
