"use client";
/**
 * AlertCard (M4-7, `12` §2.6 block 2): one sentence of what happened, the evidence (clicks by hour as a mini chart, signs, leads), the
 * spend and «сколько могли потерять», cheaper cuts first, then buttons. The pause is a «Решение» (prepared by the system, decided by the
 * person who presses); «Вернуть сейчас» needs the code; nothing here shows a raw IP (masked).
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useStepUp } from "@/components/security/step-up";
import type { AlertVM } from "@/lib/ads/protect/view";
import { needsStepUp, postJson } from "./post";

const eur = (c: number | null) => (c == null ? "—" : `${(c / 100).toFixed(0)} €`);
const TONE: Record<string, string> = { attention: "border-warn/50", alarm: "border-bad/60", autopause: "border-bad" };
const hm = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export function MiniBars({ hours }: { hours: { label: string; clicks: number }[] }) {
  if (!hours.length) return null;
  const max = Math.max(1, ...hours.map((h) => h.clicks));
  const total = hours.reduce((a, h) => a + h.clicks, 0);
  return (
    <div role="img" aria-label={`Клики по часам за сутки: всего ${total}, максимум ${max} в час`} className="flex h-8 items-end gap-px">
      {hours.map((h, i) => <span key={i} title={`${h.label}: ${h.clicks}`} className="w-full rounded-sm bg-primary/60" style={{ height: `${Math.max(4, (h.clicks / max) * 100)}%` }} />)}
    </div>
  );
}

export function AlertCard({ a, showBiz, owner }: { a: AlertVM; showBiz?: boolean; owner?: boolean }) {
  const router = useRouter(); const toast = useToast();
  const { guard, dialog } = useStepUp();
  const [busy, setBusy] = useState<string | null>(null);
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    const r = await guard(() => postJson(`/api/ads/protect/alerts/${a.id}`, { action, ...extra }), needsStepUp);
    setBusy(null);
    if (r.ok) { toast.ok(String(r.data.message ?? "Готово")); router.refresh(); } else toast.error(r.data.error ?? "Не получилось");
  }
  const autopaused = a.outcome === "autopause" && a.autopausedUntil;
  return (
    <article aria-label={`${a.levelText}: ${a.campaign}`} className={`card space-y-2 border-l-4 p-3 text-sm ${TONE[a.level] ?? ""}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{a.levelText.toUpperCase()} · {a.platform === "google" ? "Google" : "Meta"} «{a.campaign}»{showBiz && a.business ? ` · ${a.business === "polar" ? "Polar" : "HomeStory"}` : ""}</h3>
        {a.calibrating && <span className="text-xs text-muted">калибровка</span>}
      </header>
      <p>{a.headline}</p>
      {autopaused && <p className="font-semibold text-bad-text">Приостановлено защитой, вернётся в {hm(a.autopausedUntil!)} (если по кампании ничего не меняли).</p>}
      {a.signs.length > 0 && <ul className="list-disc pl-5">{a.signs.map((s) => <li key={s}>{s}</li>)}</ul>}
      <MiniBars hours={a.hours} />
      <p className="text-muted">Заявок за сутки: {a.leads ?? "—"}{a.leadsScope === "business" ? " (все заявки бизнеса: трекинг ещё не зелёный 14 дней)" : a.leadsScope === "unknown" ? " (трекинг не подтверждён)" : ""}{a.dataUntil ? ` · данные до ${hm(a.dataUntil)}` : ""}</p>
      {a.loss != null && a.level !== "attention" && <p>Если не остановить, до конца дня уйдёт ещё ≈ {eur(a.loss)}.</p>}
      {a.note && <p className="text-muted">{a.note}</p>}
      {a.reasons.length > 0 && a.level !== "attention" && <details><summary className="cursor-pointer">Сначала дешевле, чем пауза</summary><ul className="list-disc pl-5">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul></details>}
      {a.ips.length > 0 && <p className="text-muted">Повторные адреса: {a.ips.map((x) => `${x.masked} (${x.clicks})`).join(", ")}</p>}
      {a.canAct && a.status === "open" && a.kind !== "pacing" && (
        <div className="flex flex-wrap gap-2">
          {!autopaused && a.level !== "attention" && <button type="button" className="btn-primary min-h-[44px]" disabled={!!busy} onClick={() => act("pause4")}>Пауза на 4 ч</button>}
          {!autopaused && a.level !== "attention" && <button type="button" className="btn-ghost min-h-[44px]" disabled={!!busy} onClick={() => act("pause_morning")}>Пауза до утра</button>}
          {autopaused && <button type="button" className="btn-primary min-h-[44px]" disabled={!!busy} onClick={() => act("keep")}>Оставить на паузе</button>}
          {autopaused && <button type="button" className="btn-ghost min-h-[44px]" disabled={!!busy} onClick={() => act("return_now")}>Вернуть сейчас</button>}
          <button type="button" className="btn-ghost min-h-[44px]" disabled={!!busy} onClick={() => act("whitelist")}>Это нормально</button>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={!!busy} onClick={() => act("ignore24")}>Игнорировать 24 ч</button>
          {a.ips.length > 0 && a.platform === "google" && <button type="button" className="btn-ghost min-h-[44px]" disabled={!!busy} onClick={() => act("ip")}>Подготовить исключение IP</button>}
        </div>
      )}
      {a.canAct && a.kind !== "pacing" && (
        <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="Разметка срабатывания">
          <span className="text-muted">Срабатывание {a.label ? `отмечено: ${a.label === "true" ? "верно" : a.label === "false" ? "ложное" : "не знаю"}` : "верное?"}</span>
          <button type="button" className="btn-quiet min-h-[44px]" disabled={!!busy} onClick={() => act("label", { label: "true" })}>Верно</button>
          <button type="button" className="btn-quiet min-h-[44px]" disabled={!!busy} onClick={() => act("label", { label: "false" })}>Ложное</button>
          <button type="button" className="btn-quiet min-h-[44px]" disabled={!!busy} onClick={() => act("label", { label: "unknown" })}>Не знаю</button>
          {owner && a.ips.length > 0 && <a className="btn-quiet inline-flex min-h-[44px] items-center" href={`/api/ads/protect/evidence?alert=${a.id}`}>Пакет доказательств (CSV)</a>}
        </div>
      )}
      {dialog}
    </article>
  );
}
