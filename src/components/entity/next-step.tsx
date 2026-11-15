"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Icon } from "../ui";

export type NextStepAction = { label: string; href?: string; onClick?: () => void | Promise<void> };
export type NextStepProps = { situation: string; primary?: NextStepAction; others?: NextStepAction[]; why?: string; ai?: boolean };

/** Кнопка или ссылка действия; onClick может быть асинхронным — кнопка блокируется до конца. */
export function ActionButton({ a, className, children }: { a: NextStepAction; className: string; children?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  if (a.href && !a.onClick) return <Link href={a.href} className={className}>{children ?? a.label}</Link>;
  return (
    <button type="button" className={className} disabled={busy} onClick={async () => {
      if (lock.current || !a.onClick) return;
      lock.current = true; setBusy(true);
      try { await a.onClick(); } finally { lock.current = false; setBusy(false); }
    }}>{busy ? "Минуту…" : children ?? a.label}</button>
  );
}

function OthersMenu({ others, up, className, iconOnly }: { others: NextStepAction[]; up?: boolean; className?: string; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!others.length) return null;
  return (
    <span className="relative inline-block">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label="Другое" onClick={() => setOpen((v) => !v)} className={className ?? "btn-ghost min-h-[40px]"}>
        {iconOnly ? <Icon name="more" className="h-5 w-5" /> : <>Другое <Icon name="chevron" className={clsx("h-3.5 w-3.5", up ? "-rotate-90" : "rotate-90")} /></>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-menu" onClick={() => setOpen(false)} />
          <div role="menu" className={clsx("absolute right-0 z-menu w-64 overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-pop", up ? "bottom-full mb-2" : "mt-1.5")}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
            {others.map((o) => (
              <div key={o.label} role="none" onClick={() => setOpen(false)}>
                <ActionButton a={o} className="flex min-h-[44px] w-full items-center px-3 text-left text-sm hover:bg-stone focus-visible:bg-stone" />
              </div>
            ))}
          </div>
        </>
      )}
    </span>
  );
}

/**
 * «Что дальше»: ситуация одной фразой + одна главная кнопка (глагол-исход) + «Другое ▾» + «Почему» (SPEC §2.1).
 * На телефоне главная кнопка уходит в закреплённую нижнюю панель `[Главная] [💬] [📷] [⋯]`; внутри Sheet панели нет.
 */
export function NextStep({ situation, primary, others = [], why, ai }: NextStepProps): ReactNode {
  const [showWhy, setShowWhy] = useState(false);
  const box = useRef<HTMLElement>(null);
  const [bar, setBar] = useState(false);
  useEffect(() => { setBar(!!primary && !box.current?.closest("[data-sheet]")); }, [primary]);
  return (
    <section ref={box} aria-label="Что дальше" data-next-step className="rounded-card border border-primary/25 bg-primary/[0.04] p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <div className="text-label font-semibold uppercase tracking-wide text-muted">Что дальше{ai && <span className="ml-1 text-primary" title="Подготовил ИИ">✦</span>}</div>
          <p className="mt-0.5 text-sm font-medium text-ink">{situation}</p>
        </div>
        {(primary || others.length > 0 || why) && (
          <div className="flex flex-wrap items-center gap-2">
            {primary && <ActionButton a={primary} className={clsx("btn-primary min-h-[44px]", bar && "max-lg:hidden")} />}
            <span className={clsx(bar && "max-lg:hidden")}><OthersMenu others={others} /></span>
            {why && <button type="button" className="btn-quiet min-h-[40px] text-sm" aria-expanded={showWhy} onClick={() => setShowWhy((v) => !v)}>Почему</button>}
          </div>
        )}
      </div>
      {why && showWhy && <p className="mt-2 border-t border-line pt-2 text-sm text-ink-2">{why}</p>}
      {bar && primary && typeof document !== "undefined" && createPortal(
        <div data-entity-bar className="fixed inset-x-0 bottom-0 z-sheet flex items-center gap-1.5 border-t border-line bg-white/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
          <ActionButton a={primary} className="btn-primary min-h-[48px] min-w-0 flex-1 truncate" />
          <Link href="?tab=activity" aria-label="Активность и комментарии" className="btn-ghost min-h-[48px] min-w-[48px] justify-center"><Icon name="chat" className="h-5 w-5" /></Link>
          <Link href="?tab=files" aria-label="Файлы и фото" className="btn-ghost min-h-[48px] min-w-[48px] justify-center"><Icon name="camera" className="h-5 w-5" /></Link>
          {others.length > 0 && <OthersMenu others={others} up iconOnly className="btn-ghost min-h-[48px] min-w-[48px] justify-center px-2" />}
        </div>,
        document.body,
      )}
    </section>
  );
}
