"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";

type Answer = { text: string; mode: "ai" | "template"; why?: string; withheld: string[] };

/** M6-7: the marketing chat of one business. Answers come from read-only tools; numbers are inserted by the server. */
export function ChatBox({ businesses }: { businesses: { key: string; label: string }[] }) {
  const [biz, setBiz] = useState(businesses[0]?.key ?? "polar");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [a, setA] = useState<Answer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="card space-y-3 p-4" aria-label="Чат маркетинга">
      <h2 className="font-semibold">Спросить о цифрах</h2>
      <form className="space-y-2" onSubmit={async (e) => {
        e.preventDefault(); if (busy || q.trim().length < 2) return;
        setBusy(true); setErr(null);
        try { setA(await api<Answer>("/api/marketing/chat", { method: "POST", body: { business: biz, question: q } })); } catch (x) { setErr(errorMessage(x)); } finally { setBusy(false); }
      }}>
        {businesses.length > 1 && (
          <div role="radiogroup" aria-label="Бизнес" className="flex gap-1">{businesses.map((b) => <button key={b.key} type="button" role="radio" aria-checked={biz === b.key} className={biz === b.key ? "btn-primary min-h-11" : "btn-ghost min-h-11"} onClick={() => setBiz(b.key)}>{b.label}</button>)}</div>
        )}
        <label className="block text-xs text-muted">Вопрос<textarea value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} rows={2} className="input mt-0.5 block w-full" placeholder="Сколько заявок из Meta подтвердила CRM за месяц?" /></label>
        <button type="submit" className="btn-primary min-h-11" disabled={busy}>{busy ? "Считаю…" : "Спросить"}</button>
      </form>
      {err && <p className="text-sm text-bad-text">{err}</p>}
      {a && <div className="space-y-1 text-sm"><p className="whitespace-pre-line">{a.text}</p>{a.mode === "template" && <p className="text-xs text-muted">Ответ без ИИ: факты из отчётов{a.why ? ` (${a.why})` : ""}.</p>}</div>}
      <p className="text-xs text-muted">Чат только читает данные вашего бизнеса и ничего не меняет в кабинетах.</p>
    </section>
  );
}
