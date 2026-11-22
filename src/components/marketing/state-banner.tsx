// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
/**
 * StateBanner (`12` §1.2, M4-8): ONE banner above every screen of «Маркетинг» / «Реклама», by priority: the emergency stop (red,
 * `role="alert"`, «Возобновить») > the protection is silent > calibration (neutral). And the «⋯» item «Аварийный стоп» on any screen:
 * two taps, no code. Server component: reads the stop state, scope of the person only.
 */
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import type { Business } from "@/lib/db/schema";
import { EmergencyStop } from "./emergency-stop";
import { ResumeWizard } from "./resume-wizard";

const hm = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export async function StateBanner() {
  const s = await getSession();
  if (!s || !(s.businesses as Business[]).some((b) => can(s, "ads.read", { business: b }))) return null;
  const { stopSummary } = await import("@/lib/ads/killswitch");
  const rows = await stopSummary(s).catch(() => []);
  const on = rows.filter((r) => r.on);
  let calib = false, silent = false;
  if (s.features?.["ads.protection"] === true) {
    const { protectHealth } = await import("@/lib/ads/protect/health");
    const h = await protectHealth().catch(() => null);
    silent = !!h && (h.status === "silent" || h.status === "failing" || h.status === "stale");
    if (!on.length && !silent) {
      const { loadProtection } = await import("@/lib/ads/protect/settings");
      for (const b of s.businesses as Business[]) if ((await loadProtection(b).catch(() => null))?.calibrating) calib = true;
    }
  }
  return (
    <div className="mb-3 space-y-2">
      {on.length > 0 ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bad/60 bg-bad/[0.08] p-3 text-sm font-semibold text-bad-text">
          <span>Аварийный стоп включён: {on.map((r) => `${r.name} с ${r.since ? hm(r.since) : "—"}`).join(", ")}. Изменения в кабинетах, кроме пауз, заблокированы.</span>
          <span className="flex flex-wrap gap-2">{on.map((r) => <ResumeWizard key={r.scope} scope={r.scope} name={r.name} owner={s.role === "owner"} />)}</span>
        </div>
      ) : silent ? (
        <div role="alert" className="rounded-xl border border-bad/50 bg-bad/[0.06] p-3 text-sm font-semibold text-bad-text">Защита бюджета не работает (молчит или не получает данные кабинета). Откройте «Маркетинг → Защита».</div>
      ) : calib ? (
        <div role="status" className="rounded-xl border border-line p-3 text-sm text-muted">Идёт калибровка защиты: пока она только наблюдает и сообщает.</div>
      ) : null}
      {rows.some((r) => !r.on) && (
        <details className="text-right text-sm">
          <summary className="inline-flex min-h-[44px] cursor-pointer items-center rounded-lg px-2 font-semibold text-muted hover:text-ink">Аварийный стоп рекламы</summary>
          <div className="mt-1 inline-block text-left"><EmergencyStop rows={rows} compact /></div>
        </details>
      )}
    </div>
  );
}
