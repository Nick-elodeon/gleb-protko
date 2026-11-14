"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";

const T = [
  { href: "/content/studio", label: "Студия" },
  { href: "/content/approvals", label: "Согласования" },
  { href: "/content/calendar", label: "Календарь" },
];

export function ContentTabs() {
  const path = usePathname();
  if (/^\/content\/posts\//.test(path)) return null;
  return (
    <nav className="mb-6 flex gap-1 border-b border-line">
      {T.map((t) => (
        <Link key={t.href} href={t.href} className={clsx("-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold", path.startsWith(t.href) ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</Link>
      ))}
    </nav>
  );
}
