"use client";
/** «Настройки → Профиль → Двухфакторный вход» (owner, wave 4): QR / secret, first code, backup codes, off. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useStepUp } from "./step-up";
import { useConfirm } from "@/components/ui/confirm";
import { t } from "@/i18n";

type State = { enabled: boolean; enabledAt: string | null; pending: boolean; backupLeft: number; unreadable: boolean };
type Res = { ok: boolean; error?: string; stepUp?: boolean; secret?: string; uri?: string; qr?: string; backupCodes?: string[] };

async function call(body: unknown): Promise<Res> {
  const r = await fetch("/api/me/2fa", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, ...j };
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "long", year: "numeric" });

export function TwoFactorSettings({ state }: { state: State }) {
  const router = useRouter();
  const { guard, dialog } = useStepUp();
  const { ask, dialog: askDialog } = useConfirm();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } finally { setBusy(false); } };

  const start = () => run(async () => {
    const r = await call({ action: "start" });
    if (!r.ok || !r.secret || !r.qr) return setMsg({ ok: false, text: r.error ?? "Не получилось начать настройку" });
    setSetup({ secret: r.secret, qr: r.qr }); setCode("");
  });
  const confirm = (e: React.FormEvent) => { e.preventDefault(); void run(async () => {
    const r = await call({ action: "confirm", code });
    if (!r.ok) return setMsg({ ok: false, text: r.error ?? "Код не подошёл" });
    setSetup(null); setCodes(r.backupCodes ?? []); setMsg({ ok: true, text: "Двухфакторный вход включён" }); router.refresh();
  }); };
  const disable = () => run(async () => {
    if (!(await ask({ title: t("common.confirm.twoFaOff.title"), text: t("common.confirm.twoFaOff.text"), ok: t("common.confirm.twoFaOff.ok"), no: t("common.confirm.twoFaOff.no"), danger: true }))) return;
    const r = await guard(() => call({ action: "disable" }), (x) => !!x.stepUp);
    if (!r.ok) return setMsg({ ok: false, text: r.error ?? "Не получилось выключить" });
    setCodes(null); setMsg({ ok: true, text: "Двухфакторный вход выключен" }); router.refresh();
  });
  const regen = () => run(async () => {
    const r = await guard(() => call({ action: "codes" }), (x) => !!x.stepUp);
    if (!r.ok) return setMsg({ ok: false, text: r.error ?? "Не получилось" });
    setCodes(r.backupCodes ?? []); router.refresh();
  });

  return (
    <div className="card space-y-4 p-4 text-sm">
      {askDialog}
      {state.enabled ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="h-2.5 w-2.5 rounded-full bg-ok" />
            <span className="flex-1 font-semibold">Включён{state.enabledAt ? ` с ${fmt(state.enabledAt)}` : ""}. Резервных кодов осталось: {state.backupLeft}</span>
          </div>
          <p className="text-ink-2">После пароля панель спрашивает код из приложения. Смена пароля, ключа ИИ, выгрузка данных и выключение 2FA требуют кода ещё раз.</p>
          {state.unreadable && <p className="font-semibold text-bad-text">Секрет не читается: на сервере сменился ключ шифрования. Выключите 2FA резервным кодом и включите заново.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={regen}>Новые резервные коды</button>
            <button type="button" className="btn-quiet min-h-[44px] text-bad-text" disabled={busy} onClick={disable}>Выключить</button>
          </div>
        </>
      ) : setup ? (
        <form onSubmit={confirm} className="space-y-3">
          <p>1. Откройте приложение-аутентификатор (Google Authenticator, 1Password, Aegis) и отсканируйте QR-код.</p>
          <img src={setup.qr} width={220} height={220} alt="QR-код для приложения-аутентификатора" className="rounded-lg border border-line" />
          <p className="text-ink-2">Не сканируется? Введите ключ вручную: <code className="num select-all break-all rounded bg-stone-2 px-1.5 py-0.5">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
          <label className="block max-w-xs">
            <span className="label">2. Код из приложения</span>
            <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="input w-full text-[18px] tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary min-h-[44px]" disabled={busy || code.length !== 6}>{busy ? "Проверяем…" : "Включить"}</button>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setSetup(null)}>Отмена</button>
          </div>
        </form>
      ) : (
        <>
          <p>Вход по паролю и коду из приложения на телефоне. Даже если пароль узнают, без телефона в панель не войти.</p>
          <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={start}>Включить двухфакторный вход</button>
        </>
      )}
      {codes && codes.length > 0 && (
        <div className="space-y-2 rounded-xl border border-warn/30 bg-warn/[0.06] p-4">
          <p className="font-semibold">Резервные коды — сохраните их сейчас, больше они не покажутся</p>
          <p className="text-ink-2">Каждый код работает один раз, если телефона нет под рукой.</p>
          <ul className="num grid grid-cols-2 gap-1 font-semibold sm:grid-cols-5">{codes.map((c) => <li key={c} className="select-all">{c}</li>)}</ul>
        </div>
      )}
      {msg && <p role="status" className={`font-semibold ${msg.ok ? "text-ok-text" : "text-bad-text"}`}>{msg.text}</p>}
      {dialog}
    </div>
  );
}
