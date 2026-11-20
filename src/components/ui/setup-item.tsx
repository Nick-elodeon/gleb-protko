import clsx from "clsx";
import type { ReactNode } from "react";
import { StatusBadge, type BadgeTone } from "./status-badge";

/** Строка блока «Настройка · K из 8» (SPEC §4.6): что даст · статус · одна кнопка. */
export type SetupStatus = "done" | "todo" | "partial" | "check";
export const SETUP_STATUS: Record<SetupStatus, { tone: BadgeTone; label: string }> = {
  done: { tone: "good", label: "Готово" },
  todo: { tone: "muted", label: "Не сделано" },
  partial: { tone: "warn", label: "Частично" },
  check: { tone: "progress", label: "Нужно проверить" },
};

export type SetupItemProps = {
  title: string;
  gives: string;
  status: SetupStatus;
  /** Пояснение к статусу: «данные из отчёта; API ждёт одобрения Google». */
  note?: string;
  action?: { label: string; href?: string; onClick?: () => void };
  /** Пояснение «?» рядом с названием. */
  tip?: ReactNode;
  className?: string;
};

export function SetupItem({ title, gives, status, note, action, tip, className }: SetupItemProps) {
  const st = SETUP_STATUS[status];
  return (
    <li className={clsx("flex flex-wrap items-center gap-x-4 gap-y-2 py-3", className)} data-status={status}>
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex items-center gap-1 text-body font-semibold text-ink"><span className="min-w-0 break-words">{title}</span>{tip}</div>
        <div className="text-small text-muted">{gives}</div>
        {note && <div className="text-small text-ink-2">{note}</div>}
      </div>
      <StatusBadge tone={st.tone} label={st.label} />
      {action && (action.href
        ? <a href={action.href} className="btn-ghost min-w-28">{action.label}</a>
        : <button type="button" onClick={action.onClick} className="btn-ghost min-w-28">{action.label}</button>)}
    </li>
  );
}
