"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type L = "relevant" | "irrelevant" | "unsure";
const BTN: [L | null, string][] = [["relevant", "Релевантно"], ["irrelevant", "Нерелевантно"], ["unsure", "Под вопросом"], [null, "Сбросить"]];

/** Manual mark of a search term (the human's label always wins over the model's). No cabinet change. */
export function TermLabelButtons({ business, term, current }: { business: "polar" | "homestory"; term: string; current: L | null }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  async function set(label: L | null) {
    if (busy) return; setBusy(true);
    try { await api("/api/ads/google/queries", { method: "POST", body: { action: "label", business, term, label } }); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={`Метка запроса «${term}»`}>
      {BTN.map(([v, label]) => <button key={label} type="button" disabled={busy} onClick={() => set(v)} aria-pressed={v === current} className={`min-h-[36px] rounded-lg px-2 text-xs font-semibold ${v === current ? "bg-ink text-white" : "bg-stone-2 text-ink-2 hover:bg-stone-3"}`}>{label}</button>)}
    </div>
  );
}

export function ClassifyButton({ business }: { business: "polar" | "homestory" }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  async function run() {
    if (busy) return; setBusy(true);
    try {
      const r = await api<{ deterministic: number; ai: number; skippedAi?: string }>("/api/ads/google/queries", { method: "POST", body: { action: "classify", business } });
      toast.ok(`Размечено словарём: ${r.deterministic}, ИИ: ${r.ai}.${r.skippedAi ? ` ${r.skippedAi}` : ""}`); router.refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return <button type="button" className="btn-ghost" disabled={busy} onClick={run}>Разобрать запросы</button>;
}
