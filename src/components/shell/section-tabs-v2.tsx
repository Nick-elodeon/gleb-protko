"use client";
import { usePathname } from "next/navigation";
import { SectionTabs, activeTab } from "@/components/ui/section-tabs";
import { sectionForV2, visible, type Scope } from "../nav-config";

/** Вкладки раздела нового меню (§3.1): те же страницы, названия по §3.5. Стоят в layout, поэтому экраны разделов править не нужно. */
export function SectionTabsV2({ scope, features }: { scope: Scope; features?: Record<string, boolean> }) {
  const path = usePathname();
  const sec = sectionForV2(path);
  if (!sec || !visible(sec, scope)) return null;
  const tabs = sec.tabs.filter((t) => !t.flag || features?.[t.flag] === true);
  if (tabs.length < 2) return null;
  return <SectionTabs label={`${sec.label}: вкладки`} tabs={tabs} active={activeTab(path, tabs)} />;
}
