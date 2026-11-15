"use client";
import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";

/** Блок, свёрнутый на телефоне и всегда раскрытый на широком экране (аккордеон только для узких экранов). */
export function PhoneCollapse({ title, children, className, summaryClassName, defaultOpenPhone = false }: {
  title: ReactNode; children: ReactNode; className?: string; summaryClassName?: string; defaultOpenPhone?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpenPhone);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(mq.matches);
    on(); mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const shown = open || wide;
  return (
    <div className={className}>
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!open)} disabled={wide}
        className={clsx("flex min-h-[44px] w-full items-center justify-between gap-2 text-left disabled:cursor-default", summaryClassName)}>
        <span>{title}</span><span aria-hidden className={clsx("text-muted transition-transform lg:hidden", shown && "rotate-180")}>▾</span>
      </button>
      <div hidden={!shown}>{children}</div>
    </div>
  );
}
