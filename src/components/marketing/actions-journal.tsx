"use client";
/** «Журнал решений» (M3-4, M3-10): every cabinet change, its status and the 3/7-day verdicts; «Перечитать» for an unknown result. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import type { JournalRow } from "@/lib/ads/actions/view";

const STATUS: Record<string, string> = { sent: "Отправлено, ждём ответа", ok: "Выполнено", failed: "Не выполнено", unknown: "Результат неизвестен", reverted: "Возвращено", cancelled: "Отменено" };
const KIND: Record<string, string> = { pause: "Пауза", resume: "Включение", budget: "Бюджет", negative_add: "Минус-слово", keyword_pause: "Пауза ключа", revert: "Возврат" };
const VERDICT: Record<string, string> = { better: "лучше", worse: "хуже", unclear: "неясно", too_little_data: "мало данных" };

export function ActionsJournal({ rows }: { rows: JournalRow[] }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState<string | null>(null);
  async function reread(id: string) {
    setBusy(id);
    try { const r = await api<{ message: string }>(`/api/ads/actions/${id}`, { method: "POST", body: { action: "reread" } }); toast.ok(r.message); router.refresh(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  if (!rows.length) return <p className="text-sm text-muted">Изменений в кабинетах ещё не было.</p>;
  return (
    <ul className="divide-y divide-line card" aria-label="Журнал решений">
      {rows.map((r) => (
        <li key={r.id} className="space-y-1 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{KIND[r.kind] ?? r.kind}</span><span>«{r.objectName}»</span>
            <span className={r.status === "unknown" || r.status === "failed" ? "text-bad-text" : "text-muted"}>{STATUS[r.status] ?? r.status}</span>
            {r.isTest && <span className="text-xs text-muted">тест</span>}
          </div>
          <div className="text-muted">{r.before} → {r.after} · {new Date(r.at).toLocaleString("ru-RU", { timeZone: "Europe/Riga" })}{r.initiator !== "user" ? ` · ${r.initiator === "system" ? "автовозврат" : r.initiator === "protect" ? "защита" : r.initiator}` : ""}</div>
          {(r.verdict3 || r.verdict7) && <div>Эффект: {r.verdict3 ? `3 дн. — ${VERDICT[r.verdict3]}` : ""}{r.verdict7 ? `, 7 дн. — ${VERDICT[r.verdict7]}` : ""}</div>}
          {r.errorRedacted && r.status !== "ok" && <div className="text-xs text-muted">{r.errorRedacted}</div>}
          {(r.status === "unknown" || r.status === "sent") && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy === r.id} onClick={() => reread(r.id)}>Перечитать</button>}
        </li>
      ))}
    </ul>
  );
}
