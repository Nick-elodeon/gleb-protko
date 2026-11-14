"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError(null);
    const fd = new FormData(e.currentTarget);
    const res = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(fd)) });
    setBusy(false);
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error ?? "Не удалось войти");
    router.replace(/^\/(?!\/|\\)/.test(params.get("next") ?? "") ? params.get("next")! : "/");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div><label className="label" htmlFor="email">Email</label><input id="email" name="email" type="email" required autoComplete="username" className="input" /></div>
      <div><label className="label" htmlFor="password">Пароль</label><input id="password" name="password" type="password" required autoComplete="current-password" className="input" /></div>
      {error && <p role="alert" className="text-sm font-bold text-bad">{error}</p>}
      <button disabled={busy} className="btn-primary w-full">{busy ? "Входим…" : "Войти"}</button>
    </form>
  );
}
