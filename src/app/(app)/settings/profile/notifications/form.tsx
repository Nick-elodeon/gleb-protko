"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Row = { type: string; n: number; label: string; hint: string; critical: boolean; enabled: boolean };

export function MarketingNotifyForm({ initial }: { initial: Row[] }) {
  const toast = useToast();
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  async function toggle(r: Row) {
    if (r.critical || busy) return;
    setBusy(r.type);
    try {
      const res = await api<{ prefs: Row[] }>("/api/me/marketing-notifications", { method: "PUT", body: { type: r.type, enabled: !r.enabled } });
      setRows(res.prefs);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
      {rows.map((r) => (
        <li key={r.type} className="flex items-start gap-3 p-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{r.label}{r.critical && <span className="ml-2 rounded bg-warn/10 px-1.5 py-0.5 text-xs font-normal text-warn-text">всегда включено</span>}</p>
            <p className="text-sm text-ink-2">{r.hint}</p>
          </div>
          <button type="button" role="switch" aria-checked={r.enabled} aria-label={r.label} disabled={r.critical || busy === r.type} onClick={() => toggle(r)}
            className={`relative h-8 w-14 shrink-0 rounded-full transition disabled:opacity-60 ${r.enabled ? "bg-primary" : "bg-line"}`}>
            <span className={`absolute top-1 h-6 w-6 rounded-full bg-white transition-all ${r.enabled ? "left-7" : "left-1"}`} />
          </button>
        </li>
      ))}
    </ul>
  );
}
