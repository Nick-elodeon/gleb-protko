"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });

/** «Подтвердить все точные» (invoice number + exact balance, nothing else) and «Удалить выписку» (while nothing is applied). */
export function BankStatementActions({ id, exactCount, exactCents, canDelete }: { id: string; exactCount: number; exactCents: number; canDelete: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [sheet, setSheet] = useState<null | "exact" | "delete">(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const lock = useRef(false);
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setErr(null);
    try { await fn(); } catch (x) { setErr(errorMessage(x)); toast.error(x); } finally { lock.current = false; setBusy(false); }
  };
  const exact = () => run(async () => {
    const r = await api<{ applied: number; appliedCents: number; skipped: { lineId: string; reason: string }[] }>(`/api/money/bank/statements/${id}/confirm-exact`, { method: "POST", body: {} });
    toast.ok(`Применено оплат: ${r.applied} на ${eur(r.appliedCents)}${r.skipped.length ? `, пропущено: ${r.skipped.length}` : ""}`);
    if (r.skipped.length) setSkipped(r.skipped.map((s) => s.reason)); else setSheet(null);
    router.refresh();
  });
  const del = () => run(async () => { await api(`/api/money/bank/statements/${id}`, { method: "DELETE" }); toast.ok("Выписка удалена"); router.push("/finance/bank"); router.refresh(); });
  return (
    <div className="flex flex-wrap items-center gap-2" data-statement-actions>
      <button className="btn-primary" onClick={() => { setErr(null); setSkipped([]); setSheet("exact"); }} disabled={exactCount === 0}>Подтвердить все точные{exactCount ? ` (${exactCount})` : ""}</button>
      {canDelete && <button className="btn-quiet text-bad-text" onClick={() => { setErr(null); setSheet("delete"); }}>Удалить выписку</button>}
      <Sheet open={sheet === "exact"} onClose={() => setSheet(null)} title="Подтвердить все точные" size="md">
        <div className="space-y-3">
          <p className="text-sm">Будет записано оплат: <b>{exactCount}</b> на сумму <b>{eur(exactCents)}</b>.</p>
          <p className="text-sm text-muted">«Точные» — это только строки, где в назначении указан номер счёта и сумма равна остатку по этому счёту до цента. Остальные строки не затрагиваются: их вы разбираете вручную. Каждая оплата — обычный платёж в журнале, источник «банк».</p>
          {skipped.length > 0 && <div className="rounded-xl border border-warn/30 bg-warn/[0.06] px-3 py-2 text-sm"><b>Пропущено:</b><ul className="list-disc pl-5">{[...new Set(skipped)].map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          <button className="btn-primary w-full" onClick={exact} disabled={busy || exactCount === 0}>{busy ? "Записываю…" : `Подтвердить ${exactCount}`}</button>
        </div>
      </Sheet>
      <Sheet open={sheet === "delete"} onClose={() => setSheet(null)} title="Удалить выписку" size="md">
        <div className="space-y-3">
          <p className="text-sm text-muted">Удаляются файл-запись и все строки выписки. Это нужно, если файл загружен с неверными колонками. Выписку, по которой уже есть применённые платежи и расходы, удалить нельзя.</p>
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          <button className="btn-primary w-full" onClick={del} disabled={busy}>{busy ? "Удаляю…" : "Удалить выписку"}</button>
        </div>
      </Sheet>
    </div>
  );
}
