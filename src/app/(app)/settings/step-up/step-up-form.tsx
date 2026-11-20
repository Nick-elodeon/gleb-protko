"use client";
import { useState } from "react";

export function StepUpForm({ next }: { next: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="card max-w-sm space-y-3 p-4" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true); setError(null);
      const r = await fetch("/api/auth/step-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const j = await r.json().catch(() => ({}));
      setBusy(false);
      if (!r.ok) return setError(j.error ?? "Код не подошёл");
      window.location.assign(next);
    }}>
      <label className="block">
        <span className="label">Код из приложения или резервный код</span>
        <input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={20} required className="input w-full text-[18px] tracking-[0.2em]" value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm font-semibold text-bad-text">{error}</p>}
      <button className="btn-primary min-h-[44px] w-full" disabled={busy || code.trim().length < 6}>{busy ? "Проверяем…" : "Подтвердить"}</button>
    </form>
  );
}
