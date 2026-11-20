import type { ReactNode } from "react";
import clsx from "clsx";
import { Icon } from "../ui";

/**
 * 7 типов пустого состояния (SPEC §6.3) + `loading`. Всегда причина + одно действие.
 * `done` показывает время проверки и «что дальше».
 */
export type EmptyType = "first" | "filtered" | "done" | "not_connected" | "little_history" | "proposal" | "error" | "loading";
export const EMPTY_KINDS: Exclude<EmptyType, "loading">[] = ["first", "filtered", "done", "not_connected", "little_history", "proposal", "error"];

export const EMPTY_DEFAULT: Record<Exclude<EmptyType, "loading">, { title: string; icon: string; tone: string }> = {
  first: { title: "Пока пусто", icon: "inbox", tone: "text-muted" },
  filtered: { title: "По этим фильтрам ничего", icon: "search", tone: "text-muted" },
  done: { title: "Всё сделано", icon: "check", tone: "text-ok-text" },
  not_connected: { title: "Не подключено", icon: "web", tone: "text-warn-text" },
  little_history: { title: "Данных пока мало", icon: "chart", tone: "text-muted" },
  proposal: { title: "ИИ пока нечего предложить", icon: "spark", tone: "text-ai" },
  error: { title: "Не загрузилось", icon: "alert", tone: "text-bad-text" },
};

export type EmptyStateProps = {
  /** Предпочтительное имя пропса (SPEC). */
  kind?: EmptyType;
  /** Прежнее имя, пока его не заменили в экранах. */
  type?: EmptyType;
  title?: string;
  /** Причина: почему пусто и откуда появится. */
  text?: ReactNode;
  /** Единственное главное действие. */
  action?: ReactNode;
  /** Вторая строка-ссылка. */
  link?: ReactNode;
  /** Для `done`: «Проверено в 09:12». */
  checkedAt?: string;
  /** Для `done`: что дальше. */
  next?: string;
  rows?: number;
  className?: string;
  bare?: boolean;
};

export function EmptyState({ kind, type, title, text, action, link, checkedAt, next, rows = 4, className, bare }: EmptyStateProps) {
  const k: EmptyType = kind ?? type ?? "first";
  if (k === "loading") {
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
  const d = EMPTY_DEFAULT[k];
  return (
    <div role={k === "error" ? "alert" : undefined} data-kind={k} className={clsx("flex flex-col items-center px-6 py-10 text-center", !bare && "card", className)}>
      <div className={clsx("mb-3 flex h-12 w-12 items-center justify-center rounded-full", k === "proposal" ? "bg-ai-soft" : "bg-surface-sunken", d.tone)}>
        <Icon name={d.icon} />
      </div>
      <div className="h2 min-w-0 break-words">{title ?? d.title}</div>
      {text && <p className="mt-1 max-w-[68ch] text-body text-muted">{text}</p>}
      {k === "done" && checkedAt && <p className="mt-1 text-small text-muted">{checkedAt}</p>}
      {k === "done" && next && <p className="mt-1 max-w-[68ch] text-body text-ink-2">{next}</p>}
      {action && <div className="mt-4">{action}</div>}
      {link && <div className="mt-3 text-small">{link}</div>}
    </div>
  );
}
