"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

/** Password, then (wave 4, when 2FA is on) the code from the authenticator app or a backup code. */
export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<"password" | "code">("password");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);

  const done = () => {
    router.replace(/^\/(?!\/|\\)/.test(params.get("next") ?? "") ? params.get("next")! : "/");
    router.refresh();
  };

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError(null);
    const fd = new FormData(e.currentTarget);
    const res = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(fd)) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(j.error ?? "Не удалось войти");
    if (j.twoFactor) { setCode(""); setStep("code"); return; }
    done();
  }

  async function submitCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError(null);
    const res = await fetch("/api/auth/login/totp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, remember }) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(j.error ?? "Код не подошёл");
      if (res.status === 401 && /пароль ещё раз/.test(j.error ?? "")) setStep("password");
      return;
    }
    done();
  }

  if (step === "code") {
    return (
      <form onSubmit={submitCode} className="space-y-4">
        <div>
          <label className="label" htmlFor="code">Код из приложения</label>
          <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={20} className="input text-[18px] tracking-[0.25em]" value={code} onChange={(e) => setCode(e.target.value)} />
          <p className="mt-1 text-xs text-muted">6 цифр из приложения-аутентификатора. Нет телефона — введите резервный код.</p>
        </div>
        <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={remember} onChange={(e) => setRemember(e.target.checked)} />Запомнить это устройство на 30 дней</label>
        {error && <p role="alert" className="text-sm font-bold text-bad-text">{error}</p>}
        <button disabled={busy || code.trim().length < 6} className="btn-primary w-full">{busy ? "Проверяем…" : "Войти"}</button>
        <button type="button" className="btn-quiet w-full" onClick={() => { setStep("password"); setError(null); }}>Назад</button>
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div><label className="label" htmlFor="email">Email</label><input id="email" name="email" type="email" required autoComplete="username" className="input" /></div>
      <div><label className="label" htmlFor="password">Пароль</label><input id="password" name="password" type="password" required autoComplete="current-password" className="input" /></div>
      {error && <p role="alert" className="text-sm font-bold text-bad-text">{error}</p>}
      <button disabled={busy} className="btn-primary w-full">{busy ? "Входим…" : "Войти"}</button>
    </form>
  );
}
