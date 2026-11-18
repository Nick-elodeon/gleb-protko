"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

export type RuleRowView = { key: string; title: string; what: string; params: Record<string, number>; enabled: boolean };
const PARAM_LABEL: Record<string, string> = { limit: "Карточек в день (3–5)" };

/** Owner: switch a rule off, change thresholds, the daily limit of cards. Plain words; the thresholds are numbers in the units the rule names. */
export function RulesPanel({ business, rules, limit }: { business: string; rules: RuleRowView[]; limit: number }) {
  const router = useRouter(); const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  async function put(key: string, body: { enabled?: boolean; params?: Record<string, number> }) {
    if (busy) return; setBusy(key);
    try { await api("/api/marketing/rules", { method: "PUT", body: { business, key, ...body } }); toast.ok("Сохранено"); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  return (
    <section aria-label="Правила и пороги" className="space-y-3">
      <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
        <label htmlFor="limit" className="text-sm font-semibold">{PARAM_LABEL.limit}</label>
        <select id="limit" className="input w-24" defaultValue={limit} onChange={(e) => put("_engine", { params: { limit: Number(e.target.value) } })} disabled={busy === "_engine"}>{[3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select>
      </div>
      <ul className="space-y-2">
        {rules.map((r) => (
          <li key={r.key} className="card p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><p className="font-semibold">{r.key}. {r.title}</p><p className="text-sm text-muted">{r.what}</p></div>
              <button type="button" role="switch" aria-checked={r.enabled} aria-label={`Правило ${r.key} включено`} disabled={busy === r.key} onClick={() => put(r.key, { enabled: !r.enabled })} className={`relative h-8 w-14 shrink-0 rounded-full ${r.enabled ? "bg-primary" : "bg-line"}`}><span className={`absolute top-1 h-6 w-6 rounded-full bg-white transition-all ${r.enabled ? "left-7" : "left-1"}`} /></button>
            </div>
            {Object.keys(r.params).length > 0 && (
              <form className="mt-2 flex flex-wrap gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); put(r.key, { params: Object.fromEntries(Object.keys(r.params).map((k) => [k, Number(f.get(k))])) }); }}>
                {Object.entries(r.params).map(([k, v]) => <label key={k} className="text-xs text-muted">{k}<input name={k} type="number" step="any" min={0} defaultValue={v} className="input mt-0.5 block w-28" /></label>)}
                <button type="submit" className="btn-ghost self-end" disabled={busy === r.key}>Сохранить пороги</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ConfirmTrackingButton({ business, campaignId }: { business: string; campaignId: string }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  return <button type="button" className="btn-ghost" disabled={busy} onClick={async () => { setBusy(true); try { await api("/api/marketing/tracking", { method: "PUT", body: { business, platform: "meta", campaignId, confirmed: true, note: "Подтверждено владельцем" } }); toast.ok("Трекинг подтверждён"); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } }}>Трекинг подтверждён</button>;
}
