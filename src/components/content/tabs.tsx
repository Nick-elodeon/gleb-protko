"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { CONTENT_TABS, visibleTabs } from "@/components/nav-config";

/** Tabs of «Контент»: the list and the feature flags live in nav-config (`CONTENT_TABS`, wave 5). */
export function ContentTabs({ features }: { features?: Record<string, boolean> }) {
  const path = usePathname();
  if (/^\/content\/posts\//.test(path)) return null;
  const tabs = visibleTabs(CONTENT_TABS, features);
  return (
    <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold", path.startsWith(t.href) ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</Link>
      ))}
    </nav>
  );
}
