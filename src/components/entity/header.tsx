"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "../ui";

export type EntityHeaderProps = { title: ReactNode; number?: string; status?: ReactNode; meta?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } };

/**
 * Шапка карточки (SPEC §2.1): крошки · заголовок · статус · ключевые чипы · действия справа.
 * На телефоне — «‹ Назад» и заголовок в две строки; чипы переносятся под заголовок.
 */
export function EntityHeader({ title, number, status, meta, actions, back }: EntityHeaderProps): ReactNode {
  return (
    <header className="mb-4" data-entity-header>
      {back && (
        <nav aria-label="Навигация" className="mb-1 flex items-center gap-1 text-sm text-muted">
          <Link href={back.href} className="inline-flex min-h-[32px] items-center gap-1 hover:text-ink"><Icon name="back" className="h-4 w-4" /><span className="max-sm:hidden">{back.label}</span><span className="sm:hidden">Назад</span></Link>
          {number && <span className="max-sm:hidden" aria-hidden>/ <span className="num">{number}</span></span>}
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="h1 min-w-0 break-words">{number && <span className="num mr-2 text-muted">{number}</span>}{title}</h1>
            {status}
          </div>
          {meta && <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-muted">{meta}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** Небольшой чип шапки: «HS», «920 €», «@Анна», «до 12 дек». */
export function HeaderChip({ children, title, tone }: { children: ReactNode; title?: string; tone?: "warn" | "bad" | "ok" }) {
  const cls = tone === "bad" ? "bg-bad/10 text-bad" : tone === "warn" ? "bg-warn/10 text-warn" : tone === "ok" ? "bg-ok/10 text-ok" : "bg-surface-sunken text-ink-2";
  return <span title={title} className={`chip ${cls}`}>{children}</span>;
}
