"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusPill, useToast, type StatusTone } from "@/components/ui/index";
import { InfoTip } from "@/components/ui/info-tip";
import { useStepUp } from "@/components/security/step-up";
import { ConfirmDialog } from "@/components/ui/confirm";
import { t } from "@/i18n";

export type ConnView = {
  id: string; business: "polar" | "homestory"; channelLabel: string; username: string | null; state: string; stateLabel: string; status: string;
  healthCheckedAt: string | null; tokenExpiresAt: string | null; missingScopes: string[]; canPublish: boolean;
};
const TONE: Record<string, StatusTone> = { connected: "done", expiring: "waiting", expired: "problem", broken: "problem", revoked: "muted", pending: "waiting" };
const BRAND = { polar: "Polar Recovery Club", homestory: "HomeStory" } as const;
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU") : "—");

export function ConnectionsPanel({ items, canConnect, oauth, legacy, flash }: {
  items: ConnView[]; canConnect: boolean;
  oauth: Record<"meta" | "threads", { configured: boolean; reason: string | null }>;
  legacy: { configured: boolean; username: string | null; expiresAt: string | null; business: "polar" | "homestory" | null };
  flash: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const { dialog } = useStepUp();
  const [biz, setBiz] = useState<"polar" | "homestory">("polar");
  const [code, setCode] = useState<{ id: string; action: string; business?: string } | null>(null);
  const [totp, setTotp] = useState("");
  // incident 14.12: «Отключить» / «Отклонить» of an account ask first (a live account stops publishing)
  const [revokeAsk, setRevokeAsk] = useState<{ id: string; name: string; live: boolean } | null>(null);

  const act = (id: string, body: Record<string, unknown>, msg: string) => start(async () => {
    const r = await fetch(`/api/content/connections/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { toast.ok(j.message ?? msg); setCode(null); setTotp(""); router.refresh(); return; }
    if (r.status === 403 && j.stepUp) { setCode({ id, action: String(body.action), business: body.business as string | undefined }); return; }
    toast.show({ text: j.error ?? "Не получилось", tone: "bad" });
  });

  const discover = (stepUpCode?: string) => start(async () => {
    const r = await fetch(`/api/content/connections/discover`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business: biz, ...(stepUpCode ? { stepUpCode } : {}) }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { toast.ok(j.message ?? "Готово"); setCode(null); setTotp(""); router.refresh(); return; }
    if (r.status === 403 && j.stepUp) { setCode({ id: "discover", action: "discover" }); return; }
    toast.show({ text: j.error ?? "Не получилось", tone: "bad" });
  });

  const pendingRows = items.filter((i) => i.status === "pending");
  const rows = items.filter((i) => i.status !== "pending");
  return (
    <div className="space-y-6">
      {dialog}
      <ConfirmDialog open={!!revokeAsk} onClose={() => setRevokeAsk(null)} danger focusCancel busy={pending}
        title={revokeAsk?.live ? t("content.connections.revokeLiveTitle", { name: revokeAsk.name }) : t("content.connections.revokeFoundTitle", { name: revokeAsk?.name ?? "" })}
        description={revokeAsk?.live ? t("content.connections.revokeLiveText") : t("content.connections.revokeFoundText")}
        confirmLabel={revokeAsk?.live ? t("content.connections.revokeLiveYes") : t("content.common.otklonit")} cancelLabel={t("content.common.otmena")}
        onConfirm={() => { if (revokeAsk) act(revokeAsk.id, { action: "revoke" }, "Отозвано"); setRevokeAsk(null); }} />
      {flash && <p role="status" className="rounded-xl border border-warn/30 bg-warn/5 px-4 py-3 text-sm text-ink">{flash}</p>}
      <section className="card space-y-2 p-4" aria-label="Instagram по ключу сервера">
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-panel font-semibold text-ink">Instagram (прежний способ)</h2>
          <StatusPill tone={legacy.configured ? "done" : "muted"}>{legacy.configured ? "Подключён" : "Не подключён"}</StatusPill></div>
        <p className="text-small text-muted">{legacy.configured
          ? `Аккаунт${legacy.username ? ` @${legacy.username}` : ""}${legacy.expiresAt ? `, ключ действует до ${fmt(legacy.expiresAt)}` : ""}. ${legacy.business ? `Это аккаунт ${BRAND[legacy.business]}: его посты идут автоматически, у другого бренда пакетом.` : "Чей он, не известно: посты пока готовятся пакетом, публикуете вы сами."}`
          : "Без подключения работает ручной режим: система готовит пакет (картинки, подпись, теги), вы публикуете сами и отмечаете это в панели."}</p>
        {legacy.configured && !legacy.business && canConnect && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Чей это аккаунт">
            <span className="text-small text-muted">Чей это аккаунт?</span>
            {(["polar", "homestory"] as const).map((b) => <button key={b} type="button" disabled={pending} className="btn-ghost min-h-11" onClick={() => start(async () => {
              const r = await fetch("/api/content/connections/legacy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business: b }) });
              const j = await r.json().catch(() => ({}));
              if (r.ok) { toast.ok(j.message ?? "Готово"); router.refresh(); } else toast.show({ text: j.error ?? "Не получилось", tone: "bad" });
            })}>{BRAND[b]}</button>)}
          </div>
        )}
      </section>

      {canConnect && (
        <section className="card space-y-3 p-4" aria-label="Подключить аккаунт">
          <h2 className="text-panel font-semibold text-ink">Подключить аккаунты</h2>
          <label className="block max-w-xs"><span className="label">Для бренда</span>
            <select className="input w-full" value={biz} onChange={(e) => setBiz(e.target.value as "polar" | "homestory")}>
              <option value="polar">{BRAND.polar}</option><option value="homestory">{BRAND.homestory}</option></select></label>
          <div className="grid gap-3 sm:grid-cols-2">
            {([["meta", "Facebook-страница и Instagram"], ["threads", "Threads"]] as const).map(([k, l]) => (
              <div key={k} className="space-y-1.5">
                {oauth[k].configured
                  ? <a className="btn-primary min-h-[44px] w-full" href={`/api/integrations/meta/start?kind=${k}&business=${biz}`}>Подключить: {l}</a>
                  : <button className="btn-ghost min-h-[44px] w-full" disabled aria-describedby={`why-${k}`}>Подключить: {l}</button>}
                {!oauth[k].configured && <p id={`why-${k}`} className="text-small text-muted">{oauth[k].reason}</p>}
              </div>
            ))}
          </div>
          <div className="space-y-1.5">
            <button className="btn-ghost min-h-[44px] w-full sm:w-auto" disabled={pending} onClick={() => discover()}>Найти мои аккаунты</button>
            <p className="text-small text-muted">Без входа через Facebook: берём доступ рекламы Meta.<InfoTip text="Берётся ключ доступа системного пользователя из «Маркетинг → Подключения». Он не истекает и не зависит от личного аккаунта." label="Откуда берутся аккаунты" /></p>
          </div>
          <p className="text-small text-muted">Найденные аккаунты ждут вашего решения: к какому бренду их привязать.<InfoTip text="Ключи доступа хранятся зашифрованными и никогда не показываются." label="Где хранятся ключи" /></p>
        </section>
      )}

      {pendingRows.length > 0 && (
        <section className="space-y-2" aria-label="Найденные аккаунты"><h2 className="h2">Ждут привязки</h2>
          {pendingRows.map((c) => (
            <div key={c.id} className="card flex flex-wrap items-center gap-2 p-3.5">
              <span className="min-w-0 flex-1 font-semibold text-ink">{c.channelLabel} · {c.username ?? "без имени"}</span>
              {c.missingScopes.length > 0 && <span className="text-small text-warn-text">Не хватает разрешений: {c.missingScopes.length}</span>}
              {canConnect && <>
                <button className="btn-primary min-h-[44px]" disabled={pending} onClick={() => act(c.id, { action: "bind", business: biz }, "Привязано")}>Привязать к «{BRAND[biz]}»</button>
                <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => setRevokeAsk({ id: c.id, name: `${c.channelLabel} · ${c.username ?? ""}`, live: false })}>Отклонить</button></>}
            </div>))}
        </section>
      )}

      <section className="space-y-2" aria-label="Подключённые аккаунты"><h2 className="h2">Аккаунты</h2>
        {rows.length === 0 ? <p className="card px-4 py-6 text-center text-sm text-muted">Аккаунтов нет. Facebook и Threads публикуются вручную по готовому пакету.</p> : rows.map((c) => (
          <div key={c.id} className="card space-y-2 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 font-semibold text-ink">{c.channelLabel} · {c.username ?? "без имени"} <span className="font-normal text-muted">· {BRAND[c.business]}</span></span>
              <StatusPill tone={TONE[c.state] ?? "neutral"}>{c.stateLabel}</StatusPill>
            </div>
            <p className="text-small text-muted">Проверено: {fmt(c.healthCheckedAt)} · Ключ действует до: {c.tokenExpiresAt ? fmt(c.tokenExpiresAt) : "бессрочный"}{c.missingScopes.length ? ` · не хватает разрешений: ${c.missingScopes.length}` : ""}</p>
            {canConnect && c.status !== "revoked" && (
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => act(c.id, { action: "check" }, "Проверено")}>Проверить</button>
                <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => act(c.id, { action: "refresh" }, "Обновлено")}>Обновить ключ</button>
                <button className="btn-danger min-h-[44px]" disabled={pending} onClick={() => setRevokeAsk({ id: c.id, name: `${c.channelLabel} · ${c.username ?? ""}`, live: true })}>Отключить</button>
              </div>)}
          </div>))}
      </section>

      {code && (
        <form className="card space-y-2 p-4" onSubmit={(e) => { e.preventDefault(); if (code.id === "discover") { discover(totp.trim()); return; } act(code.id, { action: code.action, ...(code.business ? { business: code.business } : {}), stepUpCode: totp.trim() }, "Готово"); }}>
          <p className="text-sm text-ink">Подтвердите действие кодом из приложения-аутентификатора.</p>
          <label className="block"><span className="label">Код</span><input autoFocus inputMode="numeric" autoComplete="one-time-code" className="input w-full max-w-[220px] tracking-[0.2em]" value={totp} onChange={(e) => setTotp(e.target.value)} maxLength={20} /></label>
          <div className="flex gap-2"><button className="btn-primary min-h-[44px]" disabled={pending || totp.trim().length < 6}>Подтвердить</button><button type="button" className="btn-ghost min-h-[44px]" onClick={() => setCode(null)}>Отмена</button></div>
        </form>
      )}
    </div>
  );
}
