"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
export type SugView = { type: "invoice" | "order" | "expense"; id: string; label: string; confidence: "high" | "medium" | "low"; reasons: string[]; remainingCents: number; applicable: boolean; note?: string };
const CONF: Record<string, { text: string; cls: string }> = { high: { text: "Точное", cls: "bg-ok/10 text-ok-text" }, medium: { text: "Вероятное", cls: "bg-stone-2 text-ink-2" }, low: { text: "Возможное", cls: "bg-stone-2 text-muted" } };

type Props = {
  lineId: string; incoming: boolean; status: "open" | "matched" | "ignored"; foreign: boolean; amountCents: number;
  suggestions: SugView[]; category: { key: string; reason: string } | null; categories: { key: string; label: string }[]; canWrite: boolean;
};

/** Actions of one statement line: confirm a suggestion, choose another invoice/order/expense, create an expense, mark «не относится к бизнесу». */
export function BankLineActions({ lineId, incoming, status, foreign, amountCents, suggestions, category, categories, canWrite }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [cat, setCat] = useState(category?.key ?? "");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<SugView[] | null>(null);
  const lock = useRef(false);

  const run = async (name: string, fn: () => Promise<string | void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(name); setErr(null);
    try { const msg = await fn(); if (msg) toast.ok(msg); setOpen(false); router.refresh(); } catch (x) { setErr(errorMessage(x)); toast.error(x); } finally { lock.current = false; setBusy(null); }
  };
  const apply = (s: SugView) => run("apply:" + s.id, async () => {
    if (s.type === "expense") { await api(`/api/money/bank/lines/${lineId}/expense`, { method: "POST", body: { expenseId: s.id } }); return "Строка связана с расходом"; }
    const r = await api<{ duplicate: boolean }>(`/api/money/bank/lines/${lineId}/apply`, { method: "POST", body: { type: s.type, targetId: s.id } });
    return r.duplicate ? "Эта оплата уже записана" : `Оплата ${eur(amountCents)} записана: ${s.label.split(" · ")[0]}`;
  });
  const createExpense = () => run("expense", async () => {
    if (!cat) throw new Error("Выберите категорию расхода.");
    const r = await api<{ status: string }>(`/api/money/bank/lines/${lineId}/expense`, { method: "POST", body: { category: cat } });
    return r.status === "needs_approval" ? "Расход создан и ждёт решения владельца" : "Расход создан из строки выписки";
  });
  const ignore = () => run("ignore", async () => { await api(`/api/money/bank/lines/${lineId}/ignore`, { method: "POST", body: {} }); return "Помечено: не относится к бизнесу"; });
  const reopen = () => run("reopen", async () => { await api(`/api/money/bank/lines/${lineId}/reopen`, { method: "POST", body: {} }); return "Строка возвращена в работу"; });
  const search = async () => {
    if (q.trim().length < 2) { setErr("Введите хотя бы 2 символа: номер счёта, номер заказа или имя клиента."); return; }
    setErr(null);
    try { setFound((await api<{ items: SugView[] }>(`/api/money/bank/search?q=${encodeURIComponent(q.trim())}`)).items); } catch (x) { setErr(errorMessage(x)); }
  };

  if (!canWrite) return null;
  if (status === "ignored") return <div className="flex flex-wrap gap-2"><button className="btn-ghost min-h-[44px] px-3 text-sm" onClick={reopen} disabled={!!busy}>Вернуть в работу</button>{err && <p role="alert" className="basis-full text-sm text-bad-text">{err}</p>}</div>;
  if (status !== "open") return null;
  const top = suggestions[0];
  return (
    <div className="space-y-2" data-line-actions>
      {foreign && <p className="text-xs text-warn-text">Валюта не евро: автоматически не сопоставляется.</p>}
      {top && (
        <div className="rounded-xl border border-line bg-white p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className={"chip " + CONF[top.confidence].cls}>{CONF[top.confidence].text}</span>
            <span className="min-w-0 flex-1 basis-40 text-sm font-semibold">{top.label}</span>
            <button className="btn-primary min-h-[44px] px-3 text-sm" onClick={() => apply(top)} disabled={!!busy || !top.applicable || foreign}>{busy === "apply:" + top.id ? "Записываю…" : top.type === "expense" ? "Связать" : "Подтвердить"}</button>
          </div>
          <ul className="mt-1.5 list-disc pl-5 text-xs text-muted">{top.reasons.map((r, i) => <li key={i}>{r}</li>)}{top.note && <li className="text-warn-text">{top.note}</li>}</ul>
        </div>
      )}
      {!top && <p className="text-xs text-muted">{incoming ? "Совпадений со счетами и заказами не найдено." : "Подходящего расхода не найдено."}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {!incoming && (
          <>
            <select className="input !w-auto min-w-[10rem] max-w-full" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Категория расхода">
              <option value="">Категория…</option>{categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
            <button className="btn-ghost min-h-[44px] px-3 text-sm" onClick={createExpense} disabled={!!busy || foreign}>{busy === "expense" ? "Создаю…" : "Создать расход"}</button>
            {category && <span className="basis-full text-xs text-muted">Категория предложена: {category.reason}.</span>}
          </>
        )}
        {(suggestions.length > 1 || incoming) && <button className="btn-quiet min-h-[44px] px-3 text-sm" onClick={() => { setOpen(true); setFound(null); setQ(""); setErr(null); }}>{incoming ? "Другой счёт или заказ…" : "Другие варианты…"}</button>}
        <button className="btn-quiet min-h-[44px] px-3 text-sm" onClick={ignore} disabled={!!busy}>Не относится к бизнесу</button>
      </div>
      {err && !open && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      <Sheet open={open} onClose={() => setOpen(false)} title={incoming ? "Выбрать счёт или заказ" : "Выбрать расход"} size="md">
        <div className="space-y-3">
          <p className="text-sm text-muted">Операция на {eur(Math.abs(amountCents))}. Платёж создаётся только после вашего нажатия.</p>
          {suggestions.length > 0 && <List items={suggestions} apply={apply} busy={busy} title="Предложения" />}
          {incoming && (
            <div className="space-y-2">
              <label className="label" htmlFor={"q-" + lineId}>Найти счёт или заказ</label>
              <div className="flex gap-2"><input id={"q-" + lineId} className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="PR-2026-0007, №123 или имя клиента" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }} />
                <button className="btn-ghost min-h-[44px] px-3" onClick={search}>Найти</button></div>
              {found && (found.length ? <List items={found} apply={apply} busy={busy} title="Найдено" /> : <p className="text-sm text-muted">Ничего не найдено среди неоплаченных счетов и заказов с остатком.</p>)}
            </div>
          )}
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
        </div>
      </Sheet>
    </div>
  );
}

function List({ items, apply, busy, title }: { items: SugView[]; apply: (s: SugView) => void; busy: string | null; title: string }) {
  return (
    <div><h3 className="mb-1 text-sm font-semibold">{title}</h3>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {items.map((s) => (
          <li key={s.type + s.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1 basis-40"><span className="block text-sm font-semibold">{s.label}</span>
              <span className="block text-xs text-muted">{s.type === "expense" ? `Сумма ${eur(s.remainingCents)}` : `Остаток ${eur(s.remainingCents)}`}{s.note ? ` · ${s.note}` : ""}</span></span>
            {s.confidence && s.reasons.length > 0 && <span className={"chip " + CONF[s.confidence].cls}>{CONF[s.confidence].text}</span>}
            <button className="btn-ghost min-h-[44px] px-3 text-sm" onClick={() => apply(s)} disabled={!!busy || !s.applicable}>{s.type === "expense" ? "Связать" : "Применить"}</button>
          </li>
        ))}
      </ul></div>
  );
}
