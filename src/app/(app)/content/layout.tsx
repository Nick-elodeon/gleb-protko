import { ContentTabs } from "@/components/content/tabs";
import { guardNav } from "@/lib/page-guard";

export const dynamic = "force-dynamic";

export default async function ContentLayout({ children }: { children: React.ReactNode }) {
  await guardNav("marketing");
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="h1 mb-4">Контент</h1>
      <ContentTabs />
      {children}
    </div>
  );
}
