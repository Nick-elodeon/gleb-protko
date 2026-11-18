import { guardNav } from "@/lib/page-guard";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { AdsTabs } from "@/components/ads/tabs";
import { StateBanner } from "@/components/marketing/state-banner";

export const dynamic = "force-dynamic";

/** Section guard: `can("nav.marketing")` (see src/lib/page-guard.ts). Вкладки видны по флагу `ads.analysis`. */
export default async function Layout({ children }: { children: React.ReactNode }) {
  await guardNav("marketing");
  const features = await loadFeatureFlags();
  return <div className="page-wide"><StateBanner /><AdsTabs features={features} />{children}</div>;
}
