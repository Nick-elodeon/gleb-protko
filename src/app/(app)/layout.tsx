import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { navCounts } from "@/lib/nav-counts";
import { navMigration } from "@/lib/import/bitrix/migration";
import { Sidebar, SidebarV2, MobileNav, MobileNavV2, TopBar } from "@/components/nav";
import { ToastProvider } from "@/components/ui/toast";
import { KbdHelp } from "@/components/ui/kbd-help";
import { FormMessages } from "@/components/shell/form-messages";
import { SectionTabsAuto } from "@/components/ui/section-tabs-auto";
import { SectionTabsV2 } from "@/components/shell/section-tabs-v2";
import { StaleGuard } from "@/components/shell/stale-guard";
import { TabAlerts } from "@/components/shell/tab-alerts";
import { StopStrip } from "@/components/shell/stop-strip";
import { IntegrationBanner } from "@/components/shell/integration-banner";
import { loadAiStatusModel, loadIntegrationIssues } from "@/components/shell/load";
import { barV2 } from "@/components/nav-config";
import { barKey, visibleNav } from "@/lib/nav-role";
import { can } from "@/lib/auth/can";
import type { CreateGate } from "@/components/nav-config";

export const dynamic = "force-dynamic";

const SKIP = "sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80] focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:text-small focus:font-semibold focus:shadow-pop focus-visible:ring-2 focus-visible:ring-ink";
const MAIN = "min-w-0 flex-1 px-4 pb-24 pt-6 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink md:px-8 lg:pb-10";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  // Сюда разлогиненный обычно не доходит: `middleware` уже отправил на /login с `next`. Это запасной путь.
  if (!session) redirect("/login");
  const scope = await getScope();
  const c = await navCounts(scopeBiz(scope));
  // Какие пункты видит эта должность и какая у неё нижняя панель (0B ↔ 0A.6): решается на сервере, в браузер идёт готовый список.
  const allowed = visibleNav(session);
  const bar = barKey(session);
  const v2 = session.features["ui.owner_v2"] === true;
  // «Переезд · день N/14» — только владельцу и только пока переезд из Битрикса идёт
  const migration = session.role === "owner" ? await navMigration() : null;
  // «+ Создать»: entries behind a flag / a right (video) are shown only when both allow them
  const gate: CreateGate = { flags: Object.entries(session.features).filter(([, on]) => on === true).map(([k]) => k), actions: (["content.write"] as const).filter((a) => session.businesses.some((b) => can(session, a, { business: b }))).map(String) };
  if (!v2) {
    return (
      <ToastProvider>
        <div data-biz={scope} className="flex min-h-screen">
          <a href="#main" className={SKIP}>К содержимому</a>
          <Sidebar scope={scope} counts={c} user={session.name || "Выйти"} allowed={allowed} migration={migration} />
          <div className="flex min-w-0 flex-1 flex-col">
            <StaleGuard />
            <TopBar scope={scope} gate={gate} />
            <main id="main" tabIndex={-1} className={MAIN}><SectionTabsAuto scope={scope} features={session.features} />{children}</main>
          </div>
          <MobileNav counts={c} scope={scope} allowed={allowed} bar={bar} />
          <KbdHelp />
          <TabAlerts />
          <FormMessages />
        </div>
      </ToastProvider>
    );
  }
  // ui.owner_v2: меню 4 + «Ещё», шапка с ИИ-статусом и «Стоп всё», плашка сбоя подключения.
  const canStop = session.role === "owner" || session.role === "manager";
  const [ai, issues] = await Promise.all([
    allowed.includes("autopilot") ? loadAiStatusModel() : Promise.resolve(null),
    canStop ? loadIntegrationIssues() : Promise.resolve([]),
  ]);
  const plusInBar = barV2(bar, allowed, scope).includes("plus");
  return (
    <ToastProvider>
      <div data-biz={scope} className="flex min-h-screen">
        <a href="#main" className={SKIP}>К содержимому</a>
        <SidebarV2 scope={scope} counts={c} user={session.name || "Выйти"} allowed={allowed} role={bar} migration={migration} />
        <div className="flex min-w-0 flex-1 flex-col">
          <StaleGuard />
          <TopBar scope={scope} gate={gate} waitingN={c.decisions} v2={{ allowed, user: session.name, ai, showStop: canStop, plusInBar }} />
          <StopStrip />
          <IntegrationBanner issues={issues} />
          <main id="main" tabIndex={-1} className={MAIN}><Suspense fallback={null}><SectionTabsV2 scope={scope} features={session.features} /></Suspense>{children}</main>
        </div>
        <MobileNavV2 counts={c} scope={scope} allowed={allowed} role={bar} />
        <KbdHelp />
          <TabAlerts />
        <FormMessages />
      </div>
    </ToastProvider>
  );
}
