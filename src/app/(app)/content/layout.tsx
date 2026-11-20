import { ContentTabs } from "@/components/content/tabs";
import { guardNav } from "@/lib/page-guard";
import { loadFeatureFlags } from "@/lib/auth/flags";

export const dynamic = "force-dynamic";

export default async function ContentLayout({ children }: { children: React.ReactNode }) {
  await guardNav("marketing");
  const features = await loadFeatureFlags();
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="h1 mb-4">Контент</h1>
      <ContentTabs features={features} v2={features["ui.owner_v2"] === true} />
      {children}
    </div>
  );
}
