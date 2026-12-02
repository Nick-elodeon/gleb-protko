import { loadFeatureFlags } from "@/lib/auth/flags";
import { SeoSubTabs } from "@/components/seo/search";

export const dynamic = "force-dynamic";

/** «SEO»: the audit + (flag `content.seo_search`) positions, demand, competitors in search and the Google connection. */
export default async function SeoLayout({ children }: { children: React.ReactNode }) {
  const f = await loadFeatureFlags();
  return <><SeoSubTabs search={f["content.seo_search"] === true} />{children}</>;
}
