"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

function useCall() {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  return { busy, call: async (fn: () => Promise<unknown>, ok: string) => { if (busy) return; setBusy(true); try { await fn(); toast.ok(ok); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } } };
}

export type SiteRow = { id: string; business: string; domain: string; siteKey: string; allowedOrigins: string[]; active: boolean; cmpVendor: string | null; gtmContainerId: string | null };
export type DestRow = { id: string; business: string; platform: "meta" | "google"; externalAccountId: string; mode: string; hasCredential: boolean; liveAllowedAt: string | null; actions: Record<string, string>; testEventCode: string | null };

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

export function SitesPanel({ sites, appUrl }: { sites: SiteRow[]; appUrl: string }) {
  const { busy, call } = useCall();
  return (
    <section className="card space-y-3 p-4" aria-label="Сайты">
      <h2 className="font-semibold">Сайты (GP Track)</h2>
      <p className="text-sm text-muted">Новый сайт выключен. Включайте после юридического пакета: баннер cookie (CMP) с равными кнопками, политика приватности, чекбокс согласия на передачу данных в форме.</p>
      <ul className="divide-y divide-line">
        {sites.map((s) => (
          <li key={s.id} className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><b>{BIZ[s.business]} · {s.domain}</b>
              <button type="button" className={s.active ? "btn-ghost min-h-11" : "btn-primary min-h-11"} disabled={busy} onClick={() => call(() => api(`/api/tracking/sites/${s.id}`, { method: "PATCH", body: { active: !s.active } }), s.active ? "Сбор выключен" : "Сбор включён")}>{s.active ? "Выключить сбор" : "Включить сбор"}</button>
            </div>
            <p className="text-muted">Ключ сайта: <code className="break-all">{s.siteKey}</code> · разрешённые адреса: {s.allowedOrigins.join(", ")}</p>
            <details><summary className="cursor-pointer text-primary">Код для сайта</summary>
              <pre className="mt-2 overflow-x-auto rounded bg-sunken p-2 text-xs">{`<script src="${appUrl}/gp-track.js" data-site="${s.siteKey}" data-api="${appUrl}" defer></script>`}</pre>
            </details>
          </li>
        ))}
      </ul>
      <form className="grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void call(() => api("/api/tracking/sites", { method: "POST", body: { business: f.get("business"), domain: f.get("domain"), origins: [String(f.get("origin"))], cmpVendor: f.get("cmp") || null } }), "Сайт добавлен (выключен)"); }}>
        <label className="text-xs text-muted">Бизнес<select name="business" className="input mt-0.5 block w-full"><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
        <label className="text-xs text-muted">Домен<input name="domain" required className="input mt-0.5 block w-full" placeholder="polar-recovery-club.com" /></label>
        <label className="text-xs text-muted">Адрес (origin)<input name="origin" required className="input mt-0.5 block w-full" placeholder="https://polar-recovery-club.com" /></label>
        <label className="text-xs text-muted">CMP<input name="cmp" className="input mt-0.5 block w-full" placeholder="Cookiebot…" /></label>
        <button type="submit" className="btn-primary min-h-11 sm:col-span-4" disabled={busy}>Добавить сайт</button>
      </form>
    </section>
  );
}

export function DestinationsPanel({ dests, paused }: { dests: DestRow[]; paused: boolean }) {
  const { busy, call } = useCall();
  const [code, setCode] = useState("");
  return (
    <section className="card space-y-3 p-4" aria-label="Возврат конверсий">
      <h2 className="font-semibold">Возврат конверсий в Meta и Google</h2>
      <div className={paused ? "rounded border border-bad p-3 text-sm" : "rounded border border-line p-3 text-sm"}>
        <b>{paused ? "Все исходящие конверсии на паузе." : "Исходящие конверсии не на паузе."}</b>{" "}
        {paused
          ? <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => call(() => api("/api/conversions/pause", { method: "POST", body: { paused: false, code } }), "Пауза снята")}>Снять паузу (нужен код 2FA)</button>
          : <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => { const reason = window.prompt("Причина паузы"); if (reason) void call(() => api("/api/conversions/pause", { method: "POST", body: { paused: true, reason } }), "Конверсии на паузе"); }}>Пауза всех исходящих</button>}
      </div>
      <label className="block text-xs text-muted">Код из приложения 2FA (для подключения и смены режима)<input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" className="input mt-0.5 block w-40" /></label>
      <ul className="divide-y divide-line text-sm">
        {dests.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>{BIZ[d.business]} · {d.platform === "meta" ? "Meta CAPI" : "Google Data Manager"} · {d.externalAccountId} · режим <b>{d.mode === "off" ? "выключено" : d.mode === "test" ? "тест" : "боевой"}</b>{d.hasCredential ? "" : " · нет ключа"}</span>
            <span className="flex gap-1">
              {d.mode !== "test" && <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => call(() => api(`/api/conversions/destinations/${d.id}`, { method: "PATCH", body: { mode: "test", code } }), "Тестовый режим")}>Тест</button>}
              {d.mode === "test" && <button type="button" className="btn-ghost min-h-11" disabled={busy} title={d.liveAllowedAt ? `с ${new Date(d.liveAllowedAt).toLocaleDateString("ru-RU")}` : ""} onClick={() => call(() => api(`/api/conversions/destinations/${d.id}`, { method: "PATCH", body: { mode: "live", code } }), "Боевой режим")}>Боевой</button>}
              {d.mode !== "off" && <button type="button" className="btn-quiet min-h-11" disabled={busy} onClick={() => call(() => api(`/api/conversions/destinations/${d.id}`, { method: "PATCH", body: { mode: "off", code } }), "Выключено")}>Выключить</button>}
            </span>
          </li>
        ))}
      </ul>
      <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault(); const f = new FormData(e.currentTarget);
        const platform = String(f.get("platform"));
        const actions: Record<string, string> = {};
        for (const k of ["lead", "qualified", "booked", "attended", "paid"]) { const v = String(f.get(`a_${k}`) ?? "").trim(); if (v) actions[k] = v; }
        void call(() => api("/api/conversions/destinations", { method: "POST", body: { business: f.get("business"), platform, externalAccountId: f.get("account"), loginAccountId: f.get("login") || null, testEventCode: f.get("test") || null, secret: f.get("secret") || null, actions, code } }), "Назначение сохранено (режим не меняется)");
      }}>
        <label className="text-xs text-muted">Бизнес<select name="business" className="input mt-0.5 block w-full"><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
        <label className="text-xs text-muted">Платформа<select name="platform" className="input mt-0.5 block w-full"><option value="meta">Meta CAPI</option><option value="google">Google Data Manager</option></select></label>
        <label className="text-xs text-muted">ID набора данных Meta / аккаунта Google<input name="account" required className="input mt-0.5 block w-full" /></label>
        <label className="text-xs text-muted">Google: управляющий аккаунт (если есть)<input name="login" className="input mt-0.5 block w-full" /></label>
        <label className="text-xs text-muted">Meta: test_event_code<input name="test" className="input mt-0.5 block w-full" /></label>
        <label className="text-xs text-muted sm:col-span-2">Токен Meta CAPI или JSON-ключ сервисного аккаунта Google (хранится зашифрованным, в браузер не возвращается)<textarea name="secret" rows={3} className="input mt-0.5 block w-full" autoComplete="off" /></label>
        <fieldset className="grid gap-2 sm:col-span-2 sm:grid-cols-5"><legend className="text-xs text-muted">Этапы: Meta — имя события (Lead, Schedule, QualifiedLead, Purchase или off); Google — ID конверсионного действия UPLOAD_CLICKS</legend>
          {["lead", "qualified", "booked", "attended", "paid"].map((k) => <label key={k} className="text-xs text-muted">{k}<input name={`a_${k}`} className="input mt-0.5 block w-full" /></label>)}
        </fieldset>
        <button type="submit" className="btn-primary min-h-11 sm:col-span-2" disabled={busy}>Сохранить назначение</button>
      </form>
      <p className="text-xs text-muted">Отправляется только при согласии человека (ad_matching в форме или ad_user_data в баннере). Анкета здоровья не отправляется никогда. Боевой режим — после 14 дней теста. Google lead forms не используются.</p>
    </section>
  );
}
