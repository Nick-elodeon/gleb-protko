"use client";
/**
 * «⋯» of a Library card (owner 13.12): quick actions without opening the card. A real menu: Enter/Space/↓ open it and focus the
 * first item, ↑/↓/Home/End move, Esc closes and returns focus to the button, a tap or click outside closes it; items are 44 px tall.
 */
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { t } from "@/i18n";

export type MenuItem =
  | { key: string; label: string; href: string; download?: boolean; danger?: boolean }
  | { key: string; label: string; onSelect: () => void; danger?: boolean; disabled?: boolean };

export function CardMenu({ items, title, disabled }: { items: MenuItem[]; title: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null);
  const id = useId();
  const focusItem = (i: number) => {
    const els = list.current ? [...list.current.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")] : [];
    if (els.length) els[(i + els.length) % els.length].focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    const x = window.setTimeout(() => focusItem(0), 0);
    return () => { document.removeEventListener("pointerdown", away); window.clearTimeout(x); };
  }, [open]);
  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    const els = list.current ? [...list.current.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")] : [];
    const at = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); focusItem(at + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); focusItem(at - 1); }
    else if (e.key === "Home") { e.preventDefault(); focusItem(0); }
    else if (e.key === "End") { e.preventDefault(); focusItem(els.length - 1); }
    else if (e.key === "Tab") setOpen(false);
  };
  if (!items.length) return null;
  const cls = (danger?: boolean) => clsx("flex min-h-[44px] w-full items-center px-3 text-left text-sm outline-none hover:bg-stone-2 focus-visible:bg-stone-2", danger ? "text-bad-text" : "text-ink");
  return (
    <div ref={root} className="relative" onKeyDown={onKey} data-testid="card-menu">
      <button ref={button} type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={`${t("content.libMenu.more")}: ${title}`} title={t("content.libMenu.more")} data-testid="card-menu-button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v); }}
        onKeyDown={(e) => { if (!open && e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}
        className="flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-lg font-bold leading-none text-ink shadow-sm ring-1 ring-line hover:bg-white">⋯</button>
      {open && (
        <ul ref={list} id={id} role="menu" aria-label={`${t("content.libMenu.more")}: ${title}`} data-testid="card-menu-list"
          className="absolute right-0 top-10 z-30 min-w-[13rem] overflow-hidden rounded-xl border border-line bg-white py-1 shadow-pop">
          {items.map((it) => (
            <li key={it.key} role="none">
              {"href" in it
                ? it.download
                  ? <a role="menuitem" tabIndex={-1} href={it.href} download className={cls(it.danger)} data-action={it.key} onClick={() => close(false)}>{it.label}</a>
                  : <Link role="menuitem" tabIndex={-1} href={it.href} prefetch={false} className={cls(it.danger)} data-action={it.key} onClick={() => close(false)}>{it.label}</Link>
                : <button role="menuitem" type="button" tabIndex={-1} aria-disabled={it.disabled || undefined} className={cls(it.danger)} data-action={it.key}
                    onClick={() => { if (it.disabled) return; close(false); it.onSelect(); }}>{it.label}</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
