import { guardNav } from "@/lib/page-guard";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { AdsTabs } from "@/components/ads/tabs";
import { StateBanner } from "@/components/marketing/state-banner";

export const dynamic = "force-dynamic";

/** Section guard: `can("nav.marketing")` (see src/lib/page-guard.ts). Вкладки видны по флагу `ads.analysis`. */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const s = await guardNav("marketing");
  const features = await loadFeatureFlags();
  // `ui.owner_v2`: у владельца второго ряда вкладок нет (вкладки «Реклама» рисует оболочка); специалист (SMM, администратор) видит ряд по роли.
  const hideRow = features["ui.owner_v2"] === true && s.role === "owner";
  return <div className="page-wide"><StateBanner />{!hideRow && <AdsTabs features={features} />}{children}</div>;
}
