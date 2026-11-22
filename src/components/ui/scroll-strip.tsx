"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";

/**
 * Одна строка вкладок с горизонтальной прокруткой. На краю, за которым есть ещё вкладки, виден «туман» и стрелка;
 * активная вкладка (`aria-current`) при открытии страницы прокручивается в середину. Общая основа для всех полос вкладок.
 */
export function ScrollStrip({ children, label, className, watch }: { children: ReactNode; label: string; className?: string; /** Что меняет активную вкладку (обычно путь): при смене полоса докручивается к ней. */ watch?: string }) {
  const ref = useRef<HTMLElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const upd = () => setEdge({ left: nav.scrollLeft > 4, right: nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 4 });
    const el = nav.querySelector<HTMLElement>("[aria-current]");
    if (el) {
      const a = el.getBoundingClientRect(), n = nav.getBoundingClientRect();
      nav.scrollLeft = Math.max(0, nav.scrollLeft + (a.left - n.left) - (nav.clientWidth - a.width) / 2);
    }
    upd();
    nav.addEventListener("scroll", upd, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(upd) : null;
    ro?.observe(nav);
    return () => { nav.removeEventListener("scroll", upd); ro?.disconnect(); };
  }, [watch]);
  const fade = "pointer-events-none absolute inset-y-0 z-[1] flex w-10 items-center text-muted";
  return (
    <div className={clsx("relative mb-5", className)}>
      <nav ref={ref} aria-label={label} className="-mx-4 overflow-x-auto border-b border-line px-4 [scrollbar-width:none] md:-mx-8 md:px-8 [&::-webkit-scrollbar]:hidden">
        {children}
      </nav>
      {edge.left && <span aria-hidden className={clsx(fade, "-left-4 justify-start bg-gradient-to-r from-surface via-surface/80 to-transparent pl-4 md:-left-8 md:pl-8")}>‹</span>}
      {edge.right && <span aria-hidden data-more-tabs className={clsx(fade, "-right-4 justify-end bg-gradient-to-l from-surface via-surface/80 to-transparent pr-4 md:-right-8 md:pr-8")}>›</span>}
    </div>
  );
}
