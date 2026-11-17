"use client";
import { usePathname } from "next/navigation";
import { SectionTabs, activeTab } from "./section-tabs";
import { sectionFor, visible, type Scope } from "../nav-config";

/**
 * Вкладки раздела по адресу страницы. Стоят в layout над содержимым, поэтому страницы разделов
 * (Клиенты, Заказы, Записи, Маркетинг) править не нужно, а URL остаются прежними (0B.5).
 */
export function SectionTabsAuto({ scope, features }: { scope: Scope; features?: Record<string, boolean> }) {
  const path = usePathname();
  const sec = sectionFor(path);
  if (!sec || !visible(sec, scope)) return null;
  const tabs = sec.tabs.filter((t) => !t.flag || features?.[t.flag] === true);
  if (tabs.length < 2) return null;
  return <SectionTabs label={`${sec.label}: вкладки`} tabs={tabs} active={activeTab(path, tabs)} />;
}
