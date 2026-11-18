"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Chip = { key: string; label: string };

function useCall() {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  return { busy, call: async (fn: () => Promise<unknown>, ok: string) => { if (busy) return; setBusy(true); try { await fn(); toast.ok(ok); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } } };
}

/** «Разметить»: one tap «Откуда узнали?» or «спам» for a lead without a source. 44 px targets, 390 px first. */
export function MarkLead({ leadId, chips }: { leadId: string; chips: Chip[] }) {
  const { busy, call } = useCall();
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Откуда узнали">
      {chips.map((c) => (
        <button key={c.key} type="button" className="btn-ghost min-h-11 px-3 text-sm" disabled={busy} onClick={() => call(() => api(`/api/tracking/leads/${leadId}`, { method: "PATCH", body: { selfReported: c.key } }), "Источник отмечен")}>{c.label}</button>
      ))}
      <button type="button" className="btn-quiet min-h-11 px-3 text-sm" disabled={busy} onClick={() => call(() => api(`/api/tracking/leads/${leadId}`, { method: "PATCH", body: { spam: true } }), "Отмечено как спам: не входит в цену заявки")}>Спам</button>
    </div>
  );
}

/** M6-3: a call with a mandatory «Откуда узнали?». */
export function CallForm({ business, chips, numbers }: { business: string; chips: Chip[]; numbers: { label: string; source: string }[] }) {
  const { busy, call } = useCall();
  const [src, setSrc] = useState<string | null>(null);
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      if (!src) return;
      void call(() => api("/api/tracking/calls", { method: "POST", body: { business, startedAt: new Date(String(f.get("at"))).toISOString(), callerPhone: f.get("phone") || null, name: f.get("name") || null, numberLabel: f.get("number") || null, sourceManual: src, durationSec: f.get("min") ? Math.round(Number(String(f.get("min")).replace(",", ".")) * 60) : null } }), "Звонок записан");
    }}>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-muted">Когда<input name="at" type="datetime-local" required className="input mt-0.5 block w-full" defaultValue={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)} /></label>
        <label className="text-xs text-muted">Телефон звонившего<input name="phone" inputMode="tel" autoComplete="off" className="input mt-0.5 block w-full" placeholder="+371…" /></label>
        <label className="text-xs text-muted">Имя (если назвали)<input name="name" maxLength={120} className="input mt-0.5 block w-full" /></label>
        <label className="text-xs text-muted">Длительность, мин<input name="min" inputMode="decimal" className="input mt-0.5 block w-full" /></label>
        {numbers.length > 0 && (
          <label className="text-xs text-muted sm:col-span-2">На какой номер звонили
            <select name="number" className="input mt-0.5 block w-full"><option value="">Не знаю</option>{numbers.map((n) => <option key={n.label} value={n.label}>{n.label}</option>)}</select>
          </label>
        )}
      </div>
      <fieldset>
        <legend className="mb-1 text-xs text-muted">Откуда узнали? (обязательно)</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup">
          {chips.map((c) => <button key={c.key} type="button" role="radio" aria-checked={src === c.key} className={src === c.key ? "btn-primary min-h-11 px-3 text-sm" : "btn-ghost min-h-11 px-3 text-sm"} onClick={() => setSrc(c.key)}>{c.label}</button>)}
        </div>
      </fieldset>
      <button type="submit" className="btn-primary min-h-11" disabled={busy || !src}>Записать звонок</button>
      {!src && <p className="text-xs text-muted">Без ответа «Откуда узнали?» звонок не сохраняется.</p>}
    </form>
  );
}
