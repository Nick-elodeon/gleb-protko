"use client";
import { useState } from "react";

type Strings = { login: string; loginHint: string; name: string; email: string; emailHint: string; password: string; repeat: string; passwordHint: string; mismatch: string; submit: string; network: string; short: string; needName: string };

/** Форма приёма: строки приходят готовыми с сервера на языке приглашения. После успеха человек уже вошёл: идём в его «Сегодня». */
export function InviteForm({ token, kind, nameHint, login, s }: { token: string; kind: "join" | "reset"; nameHint: string; login?: string | null; s: Strings }) {
  const [name, setName] = useState(kind === "join" ? nameHint : "");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErr(null);
    if (kind === "join" && !name.trim()) { setErr(s.needName); return; }
    if (pw.length < 10) { setErr(s.short); return; }
    if (pw !== pw2) { setErr(s.mismatch); return; }
    setBusy(true);
    try {
      const r = await fetch(`/api/invite/${encodeURIComponent(token)}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, password: pw, email }) });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) { setErr(d.error || s.network); setBusy(false); return; }
      window.location.assign("/");
    } catch { setErr(s.network); setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
      {kind === "join" && (
        <>
          <label className="block"><span className="label">{s.name}</span>
            <input autoFocus required maxLength={80} autoComplete="name" className="input w-full" value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block"><span className="label">{s.email}</span>
            <input type="email" autoComplete="username" maxLength={120} className="input w-full" value={email} onChange={(e) => setEmail(e.target.value)} />
            <span className="mt-1 block text-small text-muted">{s.emailHint}</span></label>
        </>
      )}
      {kind === "reset" && login && (
        // owner 18.12: without a login field the browser saved the new password under another person's email it remembered on this computer
        <label className="block"><span className="label">{s.login}</span>
          <input type="email" name="username" readOnly autoComplete="username" className="input w-full opacity-80" value={login} />
          <span className="mt-1 block text-small text-muted">{s.loginHint}</span></label>
      )}
      <label className="block"><span className="label">{s.password}</span>
        <input type="password" required autoComplete="new-password" autoFocus={kind === "reset"} className="input w-full" value={pw} onChange={(e) => setPw(e.target.value)} />
        <span className="mt-1 block text-small text-muted">{s.passwordHint}</span></label>
      <label className="block"><span className="label">{s.repeat}</span>
        <input type="password" required autoComplete="new-password" className="input w-full" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      {err && <p role="alert" className="text-body font-semibold text-bad-text">{err}</p>}
      <button className="btn-primary min-h-[48px] w-full" disabled={busy}>{busy ? "…" : s.submit}</button>
    </form>
  );
}
