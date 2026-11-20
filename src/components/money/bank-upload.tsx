"use client";
import { FilePick } from "@/components/ui/file-pick";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { CsvMapping } from "@/lib/db/schema";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
type Summary = { count: number; incomingCents: number; incomingCount: number; outgoingCents: number; outgoingCount: number; periodFrom: string | null; periodTo: string | null; accountIban: string; currency: string; skipped: number; warnings: string[] };
type Csv = { encoding: string; delimiter: string; headers: string[]; sample: string[][]; rowCount: number; profile: string | null; profileLabel: string; mapping: CsvMapping; missing: string[]; saved: { id?: string; name: string }[] };
type Preview = { format: "camt053" | "csv"; fileName: string; bytes: number; knownFile: boolean; summary?: Summary; csv?: Csv; error?: string };
const dmy = (d: string | null) => (d ? d.split("-").reverse().join(".") : "—");
const BIZ: Record<string, string> = { polar: "Polar Recovery Club", homestory: "HomeStory" };
const DELIM: Record<string, string> = { ";": "точка с запятой", ",": "запятая", "\t": "табуляция", "|": "вертикальная черта" };

const FIELDS: { key: keyof CsvMapping; label: string; hint?: string }[] = [
  { key: "date", label: "Дата операции" }, { key: "amount", label: "Сумма", hint: "со знаком или вместе с колонкой «Дебет/Кредит»" },
  { key: "direction", label: "Дебет/Кредит", hint: "D/K, DBIT/CRDT, Debets/Kredīts" }, { key: "credit", label: "Приход (отдельная колонка)" }, { key: "debit", label: "Расход (отдельная колонка)" },
  { key: "currency", label: "Валюта" }, { key: "counterparty", label: "Контрагент" }, { key: "counterpartyIban", label: "Счёт контрагента" },
  { key: "reference", label: "Референс платежа" }, { key: "bankRef", label: "Номер операции в банке" }, { key: "accountIban", label: "Счёт клиента" }, { key: "valueDate", label: "Дата валютирования" },
];

/** «Загрузить выписку»: file → check (format, columns, totals) → correct the column mapping if needed → import. The file goes only to this server. */
export function BankUpload({ businesses }: { businesses: ("polar" | "homestory")[] }) {
  const router = useRouter();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [business, setBusiness] = useState<string>(businesses.length === 1 ? businesses[0] : "");
  const [prev, setPrev] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const [busy, setBusy] = useState<null | "check" | "import">(null);
  const [err, setErr] = useState<string | null>(null);
  const [save, setSave] = useState(false);
  const [profileName, setProfileName] = useState("");
  const lock = useRef(false);
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  const form = (m?: CsvMapping | null) => {
    const fd = new FormData();
    fd.set("file", file as File); if (business) fd.set("business", business);
    if (m) fd.set("mapping", JSON.stringify(m));
    return fd;
  };

  const check = async (f: File, m?: CsvMapping | null) => {
    const my = ++seq.current;
    setBusy("check"); setErr(null);
    try {
      const fd = new FormData(); fd.set("file", f); if (business) fd.set("business", business); if (m) fd.set("mapping", JSON.stringify(m));
      const p = await api<Preview>("/api/money/bank/preview", { method: "POST", body: fd });
      if (my !== seq.current) return;
      setPrev(p); if (p.csv && !m) setMapping(p.csv.mapping);
    } catch (x) { if (my === seq.current) { setPrev(null); setMapping(null); setErr(errorMessage(x)); } } finally { if (my === seq.current) setBusy(null); }
  };

  const onFile = (f: File | undefined) => {
    setPrev(null); setMapping(null); setErr(null); setSave(false); setProfileName("");
    setFile(f ?? null);
    if (f) void check(f);
  };

  // changing a column re-checks the totals (after a short pause)
  useEffect(() => {
    if (!file || !mapping || prev?.format !== "csv") return;
    const t = setTimeout(() => void check(file, mapping), 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapping]);

  const setCol = (k: keyof CsvMapping, v: string) => setMapping((m) => (m ? { ...m, [k]: v || undefined } : m));

  const doImport = async () => {
    if (!file || lock.current) return;
    lock.current = true; setBusy("import"); setErr(null);
    try {
      const fd = form(prev?.format === "csv" ? mapping : null);
      if (prev?.csv?.profile) fd.set("profile", prev.csv.profile);
      if (save && profileName.trim()) fd.set("saveProfileAs", profileName.trim());
      const r = await api<{ statementId: string; knownFile: boolean; added: number; duplicates: number; warnings: string[] }>("/api/money/bank/import", { method: "POST", body: fd });
      toast.ok(r.knownFile ? "Этот файл уже загружен" : `Загружено операций: ${r.added}${r.duplicates ? `, повторов пропущено: ${r.duplicates}` : ""}`);
      router.push(`/finance/bank/${r.statementId}`); router.refresh();
    } catch (x) { setErr(errorMessage(x)); } finally { lock.current = false; setBusy(null); }
  };

  const s = prev?.summary;
  const canImport = !!file && !!prev && !busy && !!s && !prev.error;
  return (
    <section aria-label="Загрузка выписки" className="card space-y-4 p-4" data-bank-upload>
      <div>
        <h2 className="text-lg font-semibold">Загрузить выписку</h2>
        <p className="mt-1 text-sm text-muted">Форматы: camt.053 (XML) и CSV из интернет-банка, до 5 МБ. Файл обрабатывается только на сервере панели и никуда не передаётся, в ИИ он не отправляется. Повторная загрузка того же периода ничего не дублирует.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <label className="label" htmlFor="bank-file">Файл выписки</label>
          <FilePick ref={input} id="bank-file" accept=".xml,.csv,.txt,text/csv,text/xml,application/xml" onChange={(e) => onFile(e.target.files?.[0])} />
        </div>
        {businesses.length > 1 && (
          <div className="w-full sm:w-56">
            <label className="label" htmlFor="bank-biz">Чей это счёт</label>
            <select id="bank-biz" className="input" value={business} onChange={(e) => { setBusiness(e.target.value); if (file) setTimeout(() => void check(file, mapping), 0); }}>
              <option value="">Общий (оба бизнеса)</option>{businesses.map((b) => <option key={b} value={b}>{BIZ[b]}</option>)}
            </select>
          </div>
        )}
      </div>
      {busy === "check" && <p className="text-sm text-muted" role="status">Проверяю файл…</p>}
      {err && <p role="alert" className="rounded-xl border border-bad/30 bg-bad/[0.06] px-3 py-2 text-sm text-bad-text">{err}</p>}
      {prev?.knownFile && <p className="rounded-xl border border-warn/30 bg-warn/[0.06] px-3 py-2 text-sm">Этот файл уже загружен раньше: повторная загрузка ничего не добавит.</p>}

      {prev?.csv && mapping && (
        <div className="space-y-3">
          <p className="text-sm">Формат: <b>CSV</b> · профиль: <b>{prev.csv.profileLabel}</b> · кодировка: {prev.csv.encoding} · разделитель: {DELIM[prev.csv.delimiter] ?? prev.csv.delimiter} · строк: {prev.csv.rowCount}</p>
          <details className="rounded-xl border border-line px-3 py-2" open={!!prev.error || prev.csv.missing.length > 0}>
            <summary className="cursor-pointer text-sm font-semibold">Колонки файла: проверьте и при необходимости поправьте</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {FIELDS.map((f) => (
                <label key={f.key} className="block min-w-0"><span className="label">{f.label}</span>
                  <select className="input" value={String(mapping[f.key] ?? "")} onChange={(e) => setCol(f.key, e.target.value)} aria-label={f.label}>
                    <option value="">— нет —</option>{prev.csv!.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>{f.hint && <span className="mt-1 block text-xs text-muted">{f.hint}</span>}
                </label>
              ))}
              <label className="block min-w-0"><span className="label">Назначение платежа</span>
                <select className="input" value={mapping.purpose?.[0] ?? ""} onChange={(e) => setMapping({ ...mapping, purpose: e.target.value ? [e.target.value] : undefined })} aria-label="Назначение платежа">
                  <option value="">— нет —</option>{prev.csv.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </select></label>
              <label className="block"><span className="label">Формат даты</span>
                <select className="input" value={mapping.dateFormat ?? "auto"} onChange={(e) => setMapping({ ...mapping, dateFormat: e.target.value as CsvMapping["dateFormat"] })}>
                  <option value="auto">Определить сам</option><option value="dmy">день.месяц.год</option><option value="ymd">год-месяц-день</option><option value="mdy">месяц/день/год</option></select></label>
              <label className="block"><span className="label">Десятичный разделитель</span>
                <select className="input" value={mapping.decimal ?? "auto"} onChange={(e) => setMapping({ ...mapping, decimal: e.target.value as CsvMapping["decimal"] })}>
                  <option value="auto">Определить сам</option><option value=",">запятая (12,50)</option><option value=".">точка (12.50)</option></select></label>
            </div>
            <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />Сохранить это сопоставление как профиль для следующих выписок</label>
            {save && <input className="input mt-2 max-w-xs" placeholder="Название профиля, например «Luminor, основной счёт»" maxLength={60} value={profileName} onChange={(e) => setProfileName(e.target.value)} aria-label="Название профиля" />}
          </details>
          {prev.csv.sample.length > 0 && (
            <div className="max-w-full overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[480px] text-left text-xs"><thead className="bg-stone/60"><tr>{prev.csv.headers.map((h, i) => <th key={i} className="whitespace-nowrap px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
                <tbody>{prev.csv.sample.map((r, i) => <tr key={i} className="border-t border-line">{prev.csv!.headers.map((_, j) => <td key={j} className="max-w-[14rem] truncate px-2 py-1.5">{r[j] ?? ""}</td>)}</tr>)}</tbody></table>
            </div>
          )}
        </div>
      )}
      {prev?.format === "camt053" && <p className="text-sm">Формат: <b>camt.053 (ISO 20022)</b>{s?.accountIban ? <> · счёт {s.accountIban.slice(0, 4)}…{s.accountIban.slice(-4)}</> : null}</p>}
      {prev?.error && <p role="alert" className="rounded-xl border border-bad/30 bg-bad/[0.06] px-3 py-2 text-sm text-bad-text">{prev.error}</p>}
      {s && !prev?.error && (
        <div className="rounded-xl border border-line bg-stone/40 px-3 py-2 text-sm" data-bank-summary>
          <p>Период: <b>{dmy(s.periodFrom)} – {dmy(s.periodTo)}</b> · операций: <b>{s.count}</b></p>
          <p>Поступления: <b>{eur(s.incomingCents)}</b> ({s.incomingCount}) · списания: <b>{eur(s.outgoingCents)}</b> ({s.outgoingCount}){s.skipped ? ` · служебных строк пропущено: ${s.skipped}` : ""}</p>
          {s.warnings.map((w, i) => <p key={i} className="mt-1 text-warn-text">{w}</p>)}
        </div>
      )}
      {prev && (
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" onClick={doImport} disabled={!canImport || !!busy || prev.knownFile}>{busy === "import" ? "Загружаю…" : "Загрузить выписку"}</button>
          <button className="btn-ghost" onClick={() => { setFile(null); setPrev(null); setMapping(null); setErr(null); if (input.current) input.current.value = ""; }} disabled={!!busy}>Отмена</button>
        </div>
      )}
    </section>
  );
}
