"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Icon, BizDot } from "./ui";

export type Scope = "all" | "polar" | "homestory";
export type Counts = { inbox: number; tasks: number; overdue: number; approvals: number; orders: number };

type Item = { href: string; label: string; icon: string; badge?: keyof Counts; only?: "polar" | "homestory" };
const GROUPS: { title: string; items: Item[] }[] = [
  { title: "Сегодня", items: [
    { href: "/", label: "Обзор", icon: "overview" },
    { href: "/inbox", label: "Инбокс", icon: "chat", badge: "inbox" },
    { href: "/tasks", label: "Задачи", icon: "task", badge: "overdue" },
  ] },
  { title: "Клиенты", items: [
    { href: "/crm/contacts", label: "Контакты", icon: "users" },
    { href: "/crm/deals", label: "Сделки", icon: "deal" },
    { href: "/orders", label: "Заказы", icon: "order", badge: "orders", only: "homestory" },
    { href: "/bookings", label: "Записи", icon: "drop", only: "polar" },
  ] },
  { title: "Маркетинг", items: [
    { href: "/campaigns", label: "Рассылки", icon: "megaphone" },
    { href: "/content", label: "Контент", icon: "image", badge: "approvals" },
    { href: "/ads", label: "Реклама", icon: "ads" },
  ] },
  { title: "Рост", items: [
    { href: "/analytics", label: "Аналитика", icon: "chart" },
    { href: "/lab", label: "Лаборатория", icon: "flask" },
  ] },
];

const SCOPE_LABEL: Record<Scope, string> = { all: "Все", polar: "Polar", homestory: "HomeStory" };

function isActive(path: string, href: string) {
  return href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
}

async function setScope(s: Scope) {
  await fetch("/api/scope", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope: s }) });
}

export function ScopeSwitch({ scope, compact }: { scope: Scope; compact?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState<Scope | null>(null);
  const pick = async (s: Scope) => { setPending(s); await setScope(s); router.refresh(); setPending(null); };
  return (
    <div role="radiogroup" aria-label="Направление" className={clsx("flex rounded-[10px] bg-stone-2 p-0.5", compact ? "text-xs" : "text-[13px]")}>
      {(["all", "polar", "homestory"] as Scope[]).map((s) => (
        <button key={s} role="radio" aria-checked={scope === s} onClick={() => pick(s)}
          className={clsx("flex flex-1 items-center justify-center gap-1.5 rounded-[8px] px-2.5 py-1.5 font-semibold transition-colors",
            scope === s ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-ink", pending === s && "opacity-60")}>
          {s !== "all" && <BizDot biz={s} />}{SCOPE_LABEL[s]}
        </button>
      ))}
    </div>
  );
}

export function Sidebar({ scope, counts, user }: { scope: Scope; counts: Counts; user: string }) {
  const path = usePathname();
  return (
    <aside className="sticky top-0 hidden h-screen w-[232px] shrink-0 flex-col border-r border-line bg-white/60 px-3 pb-4 pt-5 lg:flex">
      <Link href="/" className="mb-5 block px-2.5">
        <Wordmark scope={scope} />
      </Link>
      <div className="mb-4 px-1"><ScopeSwitch scope={scope} compact /></div>
      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto">
        {GROUPS.map((g) => (
          <div key={g.title}>
            <div className="mb-1 px-2.5 text-xs font-medium text-muted/80">{g.title}</div>
            {g.items.filter((it) => !it.only || scope === "all" || scope === it.only).map((it) => {
              const active = isActive(path, it.href);
              const n = it.badge ? counts[it.badge] : 0;
              return (
                <Link key={it.href} href={it.href} aria-current={active ? "page" : undefined}
                  className={clsx("flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-[14px] font-medium transition-colors",
                    active ? "bg-primary/[0.07] text-ink" : "text-ink-2 hover:bg-stone-2")}>
                  <Icon name={it.icon} className={clsx("h-[18px] w-[18px]", active ? "text-primary" : "text-muted")} />
                  <span className="flex-1 truncate">{it.label}</span>
                  {it.only && scope === "all" && <BizDot biz={it.only} />}
                  {n > 0 && <span className={clsx("num rounded-full px-1.5 text-[11px] font-semibold", it.badge === "overdue" ? "bg-bad text-white" : "bg-ink text-white")}>{n > 99 ? "99+" : n}</span>}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="mt-3 border-t border-line pt-3">
        <Link href="/settings" className={clsx("flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-[14px] font-medium", isActive(path, "/settings") ? "bg-primary/[0.07]" : "text-ink-2 hover:bg-stone-2")}>
          <Icon name="gear" className="h-[18px] w-[18px] text-muted" />Настройки
        </Link>
        <form action="/api/auth/logout" method="post">
          <button className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-[14px] font-medium text-muted hover:bg-stone-2">
            <Icon name="logout" className="h-[18px] w-[18px]" /><span className="flex-1 truncate">{user}</span>
          </button>
        </form>
      </div>
    </aside>
  );
}

/** The wordmark carries the scope: a two-tone rule under the name in "all", one colour otherwise. */
export function Wordmark({ scope }: { scope: Scope }) {
  return (
    <span className="inline-flex flex-col leading-none">
      <span className="text-[17px] font-bold tracking-[-0.02em] text-ink">Gleb Protko</span>
      <span className="mt-1.5 flex h-[3px] w-full overflow-hidden rounded-full">
        {scope !== "homestory" && <span className="h-full flex-1 bg-polar" />}
        {scope !== "polar" && <span className="h-full flex-1 bg-home" />}
      </span>
    </span>
  );
}

type Hit = { href: string; title: string; sub?: string; biz?: "polar" | "homestory"; kind: string };
const COMMANDS: Hit[] = [
  { href: "/inbox", title: "Открыть инбокс", kind: "Перейти" },
  { href: "/crm/deals", title: "Сделки", kind: "Перейти" },
  { href: "/orders", title: "Заказы HomeStory", kind: "Перейти" },
  { href: "/bookings", title: "Записи Polar", kind: "Перейти" },
  { href: "/content/approvals", title: "Контент на согласовании", kind: "Перейти" },
  { href: "/tasks", title: "Мои задачи", kind: "Перейти" },
  { href: "/campaigns/new", title: "Новая рассылка", kind: "Создать" },
  { href: "/orders/new", title: "Новый заказ HomeStory", kind: "Создать" },
  { href: "/crm/contacts?new=1", title: "Новый контакт", kind: "Создать" },
  { href: "/content/studio?new=1", title: "Новый пост", kind: "Создать" },
];

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQ(""); setSel(0); setTimeout(() => input.current?.focus(), 10); } }, [open]);
  useEffect(() => {
    const term = q.trim();
    const local = COMMANDS.filter((c) => !term || c.title.toLowerCase().includes(term.toLowerCase()));
    if (term.length < 2) { setHits(local); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctl.signal });
        const j = (await r.json()) as { hits: Hit[] };
        setHits([...j.hits, ...local]);
        setSel(0);
      } catch { /* aborted */ }
    }, 160);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);
  if (!open) return null;
  const go = (h: Hit) => { onClose(); router.push(h.href); };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/25 px-4 pt-[12vh]" onClick={onClose}>
      <div role="dialog" aria-label="Поиск" className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-white shadow-pop" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Icon name="search" className="h-5 w-5 text-muted" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Клиент, телефон, @instagram, сделка, № заказа"
            className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted/70"
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, hits.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              if (e.key === "Enter" && hits[sel]) go(hits[sel]);
            }} />
          <span className="kbd">Esc</span>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto py-2">
          {hits.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted">Ничего не нашлось. Попробуйте номер телефона или имя.</li>}
          {hits.map((h, i) => (
            <li key={h.href + i}>
              <button onMouseEnter={() => setSel(i)} onClick={() => go(h)}
                className={clsx("flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm", sel === i && "bg-stone")}>
                <span className="w-16 shrink-0 text-xs text-muted">{h.kind}</span>
                <span className="flex-1 truncate font-medium">{h.title}</span>
                {h.sub && <span className="truncate text-xs text-muted">{h.sub}</span>}
                {h.biz && <BizDot biz={h.biz} />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const CREATE = [
  { href: "/crm/contacts?new=1", label: "Контакт", icon: "users" },
  { href: "/crm/deals?new=1", label: "Сделка", icon: "deal" },
  { href: "/orders/new", label: "Заказ HomeStory", icon: "order" },
  { href: "/tasks", label: "Задача", icon: "task" },
  { href: "/content/studio?new=1", label: "Пост или сторис", icon: "image" },
  { href: "/campaigns/new", label: "Рассылка", icon: "megaphone" },
];

export function TopBar({ scope }: { scope: Scope }) {
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const onKey = useCallback(async (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const typing = target.closest("input, textarea, select, [contenteditable=true]");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); return; }
    if ((e.metaKey || e.ctrlKey) && ["1", "2", "3"].includes(e.key)) {
      e.preventDefault();
      await setScope((["all", "polar", "homestory"] as Scope[])[Number(e.key) - 1]);
      router.refresh();
      return;
    }
    if (!typing && e.key === "c" && !e.metaKey && !e.ctrlKey) setMenu(true);
    if (e.key === "Escape") setMenu(false);
  }, [router]);
  useEffect(() => { window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onKey]);
  return (
    <>
      <div className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-stone/90 px-4 backdrop-blur md:px-6">
        <Link href="/" className="lg:hidden"><Wordmark scope={scope} /></Link>
        <button onClick={() => setPalette(true)} className="hidden h-9 max-w-md flex-1 items-center gap-2 rounded-[10px] border border-line bg-white px-3 text-sm text-muted hover:border-ink/20 md:flex">
          <Icon name="search" className="h-4 w-4" /><span className="flex-1 text-left">Найти клиента, сделку, заказ</span><span className="kbd">⌘K</span>
        </button>
        <div className="flex-1 md:hidden" />
        <div className="hidden md:block lg:hidden"><ScopeSwitch scope={scope} compact /></div>
        <button onClick={() => setPalette(true)} className="btn-quiet md:hidden" aria-label="Поиск"><Icon name="search" /></button>
        <div className="relative">
          <button onClick={() => setMenu((v) => !v)} className="btn-primary" aria-expanded={menu} aria-haspopup="menu">
            <Icon name="plus" className="h-4 w-4" /><span className="hidden sm:inline">Создать</span>
          </button>
          {menu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
              <div role="menu" className="absolute right-0 z-50 mt-2 w-56 overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-pop">
                {CREATE.map((c) => (
                  <Link key={c.href} role="menuitem" href={c.href} onClick={() => setMenu(false)} className="flex items-center gap-2.5 px-3.5 py-2 text-sm hover:bg-stone">
                    <Icon name={c.icon} className="h-4 w-4 text-muted" />{c.label}
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="border-b border-line bg-stone px-4 py-2 md:hidden"><ScopeSwitch scope={scope} compact /></div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </>
  );
}

const MOBILE = [
  { href: "/", label: "Обзор", icon: "overview" },
  { href: "/inbox", label: "Инбокс", icon: "chat", badge: "inbox" as const },
  { href: "/tasks", label: "Задачи", icon: "task", badge: "overdue" as const },
  { href: "/more", label: "Ещё", icon: "menu" },
];

export function MobileNav({ counts }: { counts: Counts }) {
  const path = usePathname();
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      {MOBILE.map((it) => {
        const active = isActive(path, it.href);
        const n = it.badge ? counts[it.badge] : 0;
        return (
          <Link key={it.href} href={it.href} className={clsx("relative flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] font-semibold", active ? "text-primary" : "text-muted")}>
            <Icon name={it.icon} />
            {it.label}
            {n > 0 && <span className="num absolute right-[calc(50%-20px)] top-1.5 rounded-full bg-bad px-1.5 text-[10px] text-white">{n}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
