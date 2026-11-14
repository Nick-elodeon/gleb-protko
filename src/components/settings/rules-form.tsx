"use client";
import { useState } from "react";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { RULE_META, RULE_ORDER, offsetLabel } from "@/lib/crm/rules-meta";
import type { RuleKey } from "@/lib/settings-defaults";

type Cfg = { enabled: boolean; offsetMin: number; text: string };

/** Five auto-task rules: on/off, time offset in hours, text. Only the owner can save. */
export function RulesForm({ initial, canEdit }: { initial: Record<RuleKey, Cfg>; canEdit: boolean }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [rules, setRules] = useState(initial);
  const set = (k: RuleKey, p: Partial<Cfg>) => setRules((r) => ({ ...r, [k]: { ...r[k], ...p } }));
  const empty = RULE_ORDER.some((k) => !rules[k].text.trim());
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        try { await request("/api/automations/rules", { method: "PUT", body: { rules } }); toast.ok("Правила сохранены"); }
        catch (x) { toast.error(x, "Не удалось сохранить правила"); }
      });
    }}>
      <ul className="card divide-y divide-line">
        {RULE_ORDER.map((k) => {
          const m = RULE_META[k]; const r = rules[k];
          const hours = Math.abs(r.offsetMin) / 60;
          return (
            <li key={k} className="space-y-2 px-4 py-3">
              <label className="flex min-h-[44px] items-start gap-3">
                <input type="checkbox" className="mt-1 h-5 w-5 accent-[rgb(var(--accent))]" checked={r.enabled} disabled={!canEdit} onChange={(e) => set(k, { enabled: e.target.checked })} />
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{m.label}</span><span className="block text-xs text-muted">Когда: {m.when}. Срок: {offsetLabel(r.offsetMin)}</span></span>
              </label>
              <div className="grid gap-2 sm:grid-cols-[160px_1fr]">
                <label><span className="label">{m.dir === "before" ? "За сколько часов до" : "Через сколько часов после"}</span>
                  <input type="number" min={0} max={720} step={0.25} className="input num" disabled={!canEdit} value={hours}
                    onChange={(e) => { const h = Math.max(0, Number(e.target.value) || 0); set(k, { offsetMin: Math.round(h * 60) * (m.dir === "before" ? -1 : 1) }); }} /></label>
                <label><span className="label">{m.text === "draft" ? "Текст сообщения клиенту" : "Название задачи"}{m.vars !== "—" && <span className="font-normal text-muted"> ({m.vars})</span>}</span>
                  <textarea rows={2} className="input" disabled={!canEdit} value={r.text} onChange={(e) => set(k, { text: e.target.value })} /></label>
              </div>
            </li>
          );
        })}
      </ul>
      {canEdit ? <button className="btn-primary min-h-[44px]" disabled={busy || empty}>{busy ? "Сохраняю…" : "Сохранить правила"}</button> : <p className="text-sm text-muted">Менять правила может только владелец.</p>}
    </form>
  );
}
