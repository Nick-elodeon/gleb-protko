import Link from "next/link";
import { t } from "@/i18n";

/** «Для исполнителя»: свёрнутый блок для технических деталей (ключи, адреса, названия переменных). Владельцу открывать его не нужно. */
export function TechFold({ children, title, className }: { children: React.ReactNode; title?: string; className?: string }) {
  return (
    <details className={`rounded-xl border border-line bg-white px-3 text-sm ${className ?? ""}`} data-testid="tech-fold">
      <summary className="min-h-[44px] cursor-pointer py-2.5 font-semibold text-ink-2">{title ?? t("shell.techFold.title")}</summary>
      <div className="space-y-3 pb-3 pt-1">{children}</div>
    </details>
  );
}

/** Кнопка «Попросить исполнителя»: заводит задачу, дальше всё делает он. */
export function AskExecutor({ className }: { className?: string }) {
  return <Link href="/tasks?new=1" className={className ?? "btn-ghost min-h-[44px]"}>{t("shell.techFold.ask")}</Link>;
}
