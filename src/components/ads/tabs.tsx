"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { ADS_TABS, visibleTabs } from "@/components/nav-config";

const V2_REDIRECTED = ["/ads/ads", "/ads/history"];

/** Вкладки «Рекламы»: список и флаги — в nav-config (`ADS_TABS`). */
export function AdsTabs({ features }: { features?: Record<string, boolean> }) {
  const path = usePathname();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>("[aria-current]");
    if (el && ref.current) {
      const nav = ref.current, a = el.getBoundingClientRect(), n = nav.getBoundingClientRect();
      nav.scrollLeft = Math.max(0, nav.scrollLeft + (a.left - n.left) - (nav.clientWidth - a.width) / 2);
    }
  }, [path]);
  // `ui.owner_v2`: «Объявления» и «История» стали редиректами (/ads, /autopilot?f=ads): вкладок на них нет.
  const redirected = features?.["ui.owner_v2"] === true ? V2_REDIRECTED : [];
  const tabs = visibleTabs(ADS_TABS, features).filter((t) => !redirected.includes(t.href));
  if (tabs.length < 2) return null;
  return (
    <nav ref={ref} className="mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Разделы рекламы">
      {tabs.map((t) => {
        const on = t.href === "/ads" ? path === "/ads" : path.startsWith(t.href);
        return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold", on ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</Link>;
      })}
    </nav>
  );
}
