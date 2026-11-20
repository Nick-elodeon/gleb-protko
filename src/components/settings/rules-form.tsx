"use client";
import { useState } from "react";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { RULE_META, RULE_ORDER, OFFSET_UNIT_LABEL, joinOffset, offsetWords, splitOffset, type OffsetUnit } from "@/lib/crm/rules-meta";
import type { RuleKey } from "@/lib/settings-defaults";

type Cfg = { enabled: boolean; offsetMin: number; text: string };

/** Five auto-task rules: on/off, time offset in hours, text. Only the owner can save. */
export function RulesForm({ initial, canEdit }: { initial: Record<RuleKey, Cfg>; canEdit: boolean }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [rules, setRules] = useState(initial);
  // the unit the owner picked stays while he types (15 минут → 15 → 150 does not jump to «часов»)
  const [units, setUnits] = useState<Record<RuleKey, OffsetUnit>>(() => Object.fromEntries(RULE_ORDER.map((k) => [k, splitOffset(initial[k].offsetMin).unit])) as Record<RuleKey, OffsetUnit>);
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
          const unit = units[k];
          const amount = Math.abs(r.offsetMin) / ({ min: 1, hour: 60, day: 1440 }[unit]);
          return (
            <li key={k} className="space-y-2 px-4 py-3">
              <label className="flex min-h-[44px] items-start gap-3">
                <input type="checkbox" className="mt-1 h-5 w-5 accent-[rgb(var(--accent))]" checked={r.enabled} disabled={!canEdit} onChange={(e) => set(k, { enabled: e.target.checked })} />
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{m.label}</span><span className="block text-xs text-muted">Когда: {m.when}. Срок: {offsetWords(r.offsetMin)}</span></span>
              </label>
              <div className="grid gap-2 sm:grid-cols-[220px_1fr]">
                <div>
                  <span className="label">{m.dir === "before" ? "За сколько до события" : "Через сколько после события"}</span>
                  <span className="flex gap-2">
                    <input type="number" min={0} max={999} step={1} inputMode="numeric" aria-label={m.dir === "before" ? "За сколько до" : "Через сколько после"} className="input num min-w-0 flex-1" disabled={!canEdit} value={Number.isInteger(amount) ? amount : Math.round(amount)}
                      onChange={(e) => set(k, { offsetMin: joinOffset(Number(e.target.value), unit, m.dir) })} />
                    <select aria-label="Единица срока" className="input w-auto" disabled={!canEdit} value={unit}
                      onChange={(e) => { const u = e.target.value as OffsetUnit; setUnits((x) => ({ ...x, [k]: u })); set(k, { offsetMin: joinOffset(Math.round(amount), u, m.dir) }); }}>
                      {(Object.keys(OFFSET_UNIT_LABEL) as OffsetUnit[]).map((u) => <option key={u} value={u}>{OFFSET_UNIT_LABEL[u]}</option>)}
                    </select>
                  </span>
                </div>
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
