import type { ReactNode } from "react";
import clsx from "clsx";
import { Icon } from "../ui";

/** 5 типов пустого состояния (debate-design Р4.5). «Без ключа или канала» — это не пустота, а HumanStep (волна 2–3). */
export type EmptyType = "first" | "filtered" | "done" | "error" | "loading";

const DEFAULT: Record<Exclude<EmptyType, "loading">, { title: string; icon: string }> = {
  first: { title: "Пока пусто", icon: "inbox" },
  filtered: { title: "По этим фильтрам ничего", icon: "search" },
  done: { title: "Всё сделано ✓", icon: "check" },
  error: { title: "Не загрузилось", icon: "alert" },
};

export type EmptyStateProps = {
  type?: EmptyType;
  title?: string;
  /** Одна фраза «откуда это появится» или что делать дальше. */
  text?: ReactNode;
  /** Единственное главное действие: кнопка «Создать задачу», «Сбросить фильтры», «Повторить». */
  action?: ReactNode;
  /** Вторая строка-ссылка («Какие задачи создаются сами»). */
  link?: ReactNode;
  /** Число строк-скелетонов для loading. */
  rows?: number;
  className?: string;
  /** Без рамки-карточки: для вставки внутрь карточки или панели. */
  bare?: boolean;
};

export function EmptyState({ type = "first", title, text, action, link, rows = 4, className, bare }: EmptyStateProps) {
  if (type === "loading") {
    return (
      <div role="status" aria-busy="true" aria-label="Загрузка" className={clsx(!bare && "card", "divide-y divide-line", className)}>
        {Array.from({ length: Math.min(5, Math.max(3, rows)) }, (_, i) => (
          <div key={i} className="flex h-14 items-center gap-3 px-4">
            <span className="h-5 w-5 animate-pulse rounded-full bg-stone-2" />
            <span className="h-3 flex-1 animate-pulse rounded-full bg-stone-2" style={{ maxWidth: `${70 - i * 9}%` }} />
            <span className="hidden h-3 w-16 animate-pulse rounded-full bg-stone-2 sm:block" />
          </div>
        ))}
      </div>
    );
  }
  const d = DEFAULT[type];
  return (
    <div role={type === "error" ? "alert" : undefined} className={clsx("flex flex-col items-center px-6 py-10 text-center", !bare && "card", className)}>
      <div className={clsx("mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-sunken", type === "error" ? "text-bad" : type === "done" ? "text-ok" : "text-muted")}>
        <Icon name={d.icon} />
      </div>
      <div className="h2">{title ?? d.title}</div>
      {text && <p className="mt-1 max-w-sm text-sm text-muted">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
      {link && <div className="mt-3 text-sm">{link}</div>}
    </div>
  );
}
