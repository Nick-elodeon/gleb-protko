import { redirect } from "next/navigation";
import { showSpecialist, redirectUnlessSpecialist } from "@/lib/ads/specialist";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { EmptyState } from "@/components/ui/empty-state";
import { NotConnected } from "@/components/ui/not-connected";
import { ProtectHealthLine, ProtectStatus } from "@/components/marketing/protect/protect-status";
import { AlertCard } from "@/components/marketing/protect/alert-card";
import { AlertLog } from "@/components/marketing/protect/alert-log";
import { ThresholdForm } from "@/components/marketing/protect/threshold-form";
import { EmergencyStop } from "@/components/marketing/emergency-stop";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

/**
 * «Маркетинг → Защита» (M4-7, `12` §2.6): segments «Сейчас · История · Пороги». Scope on the server (`marketingScope`): a HomeStory
 * manager sees only HomeStory alerts; unassigned ones only the owner. 390 px first: one column; on wide screens status + stop on the right.
 */
export default async function ProtectPage({ searchParams }: { searchParams: Promise<{ biz?: string; v?: string; f?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.protection"] !== true || !can(s, "ads.killswitch.set")) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const biz = ms.biz.filter((b) => s.businesses.includes(b)) as Business[];
  // Виды «История» и «Пороги» (тонкие настройки) — только специалисту: у владельца с `ui.owner_v2` один экран «Сейчас» без ряда.
  const specialist = await showSpecialist(s);
  const v = specialist && (sp.v === "log" || sp.v === "rules") ? sp.v : "now";
  const owner = s.role === "owner";
  const qs = (extra: Record<string, string | null>) => `?${new URLSearchParams(Object.entries({ ...(sp.biz ? { biz: sp.biz } : {}), ...extra }).filter(([, x]) => x != null) as [string, string][]).toString()}`;
  const V = await import("@/lib/ads/protect/view");
  const { stopSummary } = await import("@/lib/ads/killswitch");
  const [health, status, stops] = await Promise.all([V.screenHealth(), Promise.all(biz.map((b) => V.statusFor(b))), stopSummary(s)]);
  const canRun = biz.some((b) => can(s, "ads.propose", { business: b }));
  const connected = status.some((x) => x.campaigns > 0);
  const tabs: [string, string][] = [["now", "Сейчас"], ["log", "История"], ["rules", "Пороги"]];
  return (
    <div className="page-wide space-y-4">
      <MarketingHeader ms={ms} title="Защита" sub="Тревоги по расходу без заявок, автопаузы по вашим правилам и аварийный стоп. Решения о деньгах — через «Решения»." />
      {specialist && <nav aria-label="Разделы защиты" className="flex gap-2 text-sm">
        {tabs.map(([k, l]) => <a key={k} href={qs({ v: k === "now" ? null : k })} aria-current={v === k ? "page" : undefined} className="inline-flex min-h-[44px] items-center px-3">{l}</a>)}
      </nav>}
      <ProtectHealthLine health={health} canRun={canRun} />
      {v === "now" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
          <section aria-label="Активные тревоги" className="space-y-3 lg:order-1">
            {!connected ? <NotConnected what="Рекламный кабинет" manualAction="включите дневной лимит в самом кабинете: защита не может работать без доступа к кабинету." href="/marketing/connections" hrefLabel="Подключения" /> : null}
            {await (async () => {
              const alerts = await V.listAlerts(s, biz, { open: true });
              if (!alerts.length) return <EmptyState type="done" title="Подозрительных кликов нет" text={`${health.lastAt ? `Последняя проверка ${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit" }).format(new Date(health.lastAt))}. ` : ""}Пока кликов мало (меньше 20 в окне), защита только наблюдает.`} />;
              return alerts.map((a) => <AlertCard key={a.id} a={a} showBiz={ms.biz.length > 1} owner={owner} />);
            })()}
          </section>
          <aside className="space-y-3 lg:order-2 lg:sticky lg:top-4 lg:self-start">
            <ProtectStatus items={status} showBiz={ms.biz.length > 1} />
            <EmergencyStop rows={stops} />
          </aside>
        </div>
      )}
      {v === "log" && <AlertLog rows={await V.journal(s, biz, sp.f ?? null)} filter={sp.f ?? null} hrefOf={(f) => qs({ v: "log", f })} />}
      {v === "rules" && (owner ? (
        <div className="space-y-6">
          {await Promise.all(biz.map(async (b) => {
            const { replayHistory, accuracy } = await import("@/lib/ads/protect/report");
            const { ipExclusionReport } = await import("@/lib/ads/protect/ipx");
            const [r, rep, acc, ipr] = await Promise.all([V.rulesFor(b), replayHistory(b, 90).catch(() => null), accuracy(b), ipExclusionReport(b)]);
            return (
              <section key={b} aria-label={`Пороги ${b}`} className="space-y-3">
                {ms.biz.length > 1 && <h2 className="h2">{b === "polar" ? "Polar" : "HomeStory"}</h2>}
                {rep && (
                  <div className="card space-y-1 p-3 text-sm" data-testid="replay">
                    <p className="font-semibold">Сколько бы сработало за 90 дней (по истории)</p>
                    <p>Уровень по признакам: внимание {rep.counts.attention} · тревога {rep.counts.alarm} · «автопауза» {rep.counts.autopause} · кампаний: {rep.campaigns}</p>
                    <p data-testid="replay-acted">При текущих режимах: на паузу встало бы {rep.acted.paused}, решений о паузе {rep.acted.proposed}, только сообщений {rep.acted.notified}{rep.acted.exempt ? ` (из них ${rep.acted.exempt} — бренд / «не трогать»)` : ""}{rep.acted.limited ? `; лимиты остановили бы ${rep.acted.limited}` : ""}.</p>
                    {rep.events.filter((e) => e.level !== "attention").slice(0, 5).map((e) => <p key={`${e.date}${e.campaignId}`} className="text-muted">{e.date} · {e.campaign}: уровень «{e.level === "alarm" ? "тревога" : "автопауза"}» ({e.signs.join(", ")})</p>)}
                    <details><summary className="cursor-pointer text-muted">Как считали</summary><ul className="list-disc pl-5 text-muted">{rep.notes.map((n) => <li key={n}>{n}</li>)}</ul></details>
                  </div>
                )}
                <div className="card p-3 text-sm">
                  <p className="font-semibold">Точность за 4 недели</p>
                  <p>Срабатываний {acc.alerts}: верных {acc.truePos}, ложных {acc.falsePos}, без отметки {acc.unlabeled}{acc.precision != null ? ` · точность ${Math.round(acc.precision * 100)} %` : ""}</p>
                  {acc.proposals.map((p) => <p key={p} className="text-muted">Предложение: {p}</p>)}
                </div>
                <div className="card p-3 text-sm">
                  <p className="font-semibold">Исключения IP</p>
                  <p>Активных {ipr.active} · отрезано кликов (по журналу визитов): {ipr.cut}</p>
                  {ipr.rows.slice(0, 10).map((x) => <p key={x.cidr} className="text-muted">{x.masked} · {x.status} · до {x.expiresAt} · кликов до исключения {x.clicksBefore}, после {x.since}</p>)}
                </div>
                <ThresholdForm r={r} />
              </section>
            );
          }))}
        </div>
      ) : <EmptyState type="first" title="Настройки защиты — у владельца" text="Режимы и пороги настраивает владелец. Срабатывания можно отмечать верными или ложными." />)}
    </div>
  );
}
