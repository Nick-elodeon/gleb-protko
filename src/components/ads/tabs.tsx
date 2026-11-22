"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { ADS_TABS, visibleTabs } from "@/components/nav-config";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import { t as tl } from "@/i18n";

const V2_REDIRECTED = ["/ads/ads", "/ads/history"];

/** Вкладки «Рекламы»: список и флаги — в nav-config (`ADS_TABS`). */
export function AdsTabs({ features }: { features?: Record<string, boolean> }) {
  const path = usePathname();
  // `ui.owner_v2`: «Объявления» и «История» стали редиректами (/ads, /autopilot?f=ads): вкладок на них нет.
  const redirected = features?.["ui.owner_v2"] === true ? V2_REDIRECTED : [];
  const tabs = visibleTabs(ADS_TABS, features).filter((t) => !redirected.includes(t.href));
  if (tabs.length < 2) return null;
  return (
    <ScrollStrip label={tl("shell.tabs.razdelyReklamy")} watch={path} className="!mb-6">
      <div className="flex min-w-max gap-1">
        {tabs.map((t) => {
          const on = t.href === "/ads" ? path === "/ads" : path.startsWith(t.href);
          return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={clsx("-mb-px flex min-h-[44px] items-center whitespace-nowrap border-b-2 px-3 text-sm font-semibold", on ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</Link>;
        })}
      </div>
    </ScrollStrip>
  );
}
