import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { navCounts } from "@/lib/nav-counts";
import { Sidebar, MobileNav, TopBar } from "@/components/nav";
import { ToastProvider } from "@/components/ui/toast";
import { KbdHelp } from "@/components/ui/kbd-help";
import { SectionTabsAuto } from "@/components/ui/section-tabs-auto";
import { barKey, visibleNav } from "@/lib/nav-role";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");
  const scope = await getScope();
  const c = await navCounts(scopeBiz(scope));
  // Какие пункты видит эта должность и какая у неё нижняя панель (0B ↔ 0A.6): решается на сервере, в браузер идёт готовый список.
  const allowed = visibleNav(session);
  const bar = barKey(session);
  return (
    <ToastProvider>
      <div data-biz={scope} className="flex min-h-screen">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80] focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-pop">К содержимому</a>
        <Sidebar scope={scope} counts={c} user={session.name || "Выйти"} allowed={allowed} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar scope={scope} />
          <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-4 pb-24 pt-6 outline-none md:px-8 lg:pb-10"><SectionTabsAuto scope={scope} features={session.features} />{children}</main>
        </div>
        <MobileNav counts={c} scope={scope} allowed={allowed} bar={bar} />
        <KbdHelp />
      </div>
    </ToastProvider>
  );
}
