/** ProtectStatus (M4-7, `12` §2.6 block 1): mode, calibration, coverage, last signal — and a RED line when the protection itself is silent. */
import type { StatusVM } from "@/lib/ads/protect/view";
import type { ProtectHealth } from "@/lib/ads/protect/health";
import { RunNowButton } from "./run-now";

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const hm = (iso: string | null) => (iso ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "—");

export function ProtectHealthLine({ health, canRun }: { health: ProtectHealth; canRun: boolean }) {
  if (health.status === "ok") return <p className="text-sm text-muted" data-testid="protect-ok">✔ Защита работает · последняя проверка {hm(health.lastAt)}</p>;
  if (health.status === "off") return <p className="text-sm text-muted">Защита выключена.</p>;
  const text = health.status === "never" ? "Проверка ещё не выполнялась." : health.status === "failing" ? `Проверка падает с ошибкой (${health.error ?? "—"}).` : health.status === "stale" ? `Проверка идёт, но ${health.error ?? "нет свежих данных кабинета"} — проверьте подключение и токен.` : `Проверка не выполнялась с ${hm(health.lastAt)}.`;
  return (
    <div role="alert" data-testid="protect-silent" className="flex flex-wrap items-center gap-2 rounded-xl border border-bad/50 bg-bad/[0.07] p-3 text-sm font-semibold text-bad-text">
      <span>Сбой самой защиты: {text} Пока защита молчит, держите дневные лимиты в кабинетах.</span>
      {canRun && <RunNowButton />}
    </div>
  );
}

export function ProtectStatus({ items, showBiz }: { items: StatusVM[]; showBiz: boolean }) {
  return (
    <section aria-label="Статус защиты" className="space-y-2">
      {items.map((s) => (
        <div key={s.business} className="card space-y-1 p-3 text-sm">
          {showBiz && <p className="font-semibold">{BIZ[s.business]}</p>}
          <p>Режим: <span className="font-semibold">{s.modeText}</span> · следим за {s.campaigns} {s.campaigns === 1 ? "кампанией" : "кампаниями"}{s.autoCampaigns ? ` · автопауза: ${s.autoCampaigns}` : ""}{s.proposeCampaigns ? ` · предлагать паузу: ${s.proposeCampaigns}` : ""}</p>
          {s.calibrating && <p className="text-muted">Идёт калибровка: ещё {s.calibrationDaysLeft} дн. защита только наблюдает и сообщает, ночью не будит.</p>}
          <p className="text-muted">Последний сигнал: {s.lastSignal ?? "не было"}</p>
        </div>
      ))}
    </section>
  );
}
