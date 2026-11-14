import { ContentTabs } from "@/components/content/tabs";

export default function ContentLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="h1 mb-4">Контент</h1>
      <ContentTabs />
      {children}
    </div>
  );
}
