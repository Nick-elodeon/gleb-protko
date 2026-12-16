"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { createPortal } from "react-dom";
import { Icon, BizDot, Avatar } from "./ui";
import { Dialog } from "./ui/dialog";
import { useToast } from "./ui/toast";
import { api } from "@/lib/api-client";
import { DecisionsQuick } from "@/app/(app)/decisions/_components/quick";
import {
  NAV_GROUPS, SETTINGS_ITEMS, CREATE_ACTIONS, GO_ACTIONS, BOTTOM_BAR, visible, countFor, isCardPath,
  CREATE_ACTIONS_V2, createAllowed, type CreateGate, V2_ITEMS, V2_BAR_LABEL, allLabel, ALL_SECTIONS_HREF, isAllSectionsActive, moreLabel, menuV2, barV2, goActionsV2, isV2Active, isInMoreV2,
  type Scope, type Counts, type NavItem, type NavItemId, type BarKey, type Action, type BadgeKey, type V2Item,
} from "./nav-config";
import { AiStatus, type AiStatusModel } from "./shell/ai-status";
import { StopAllButton } from "./shell/stop-all-button";
import { t as tl } from "@/i18n";

export type { Scope, Counts };

const SCOPE_LABEL: Record<Scope, string> = { get all() { return tl("common.common.vse"); }, polar: "Polar", homestory: "HomeStory" };
const SCOPES: Scope[] = ["all", "polar", "homestory"];

function isActive(path: string, href: string) {
  return href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
}

function CountBadge({ n, tone, label, title }: { n: number; tone: "bad" | "ink"; label: string; title?: string }) {
  if (n <= 0) return null;
  return (
    <span title={title} className={clsx("num rounded-full px-1.5 text-micro font-semibold text-white", tone === "bad" ? "bg-bad" : "bg-ink")}>
      {n > 99 ? "99+" : n}<span className="sr-only"> {label}</span>
    </span>
  );
}
/**
 * Round 7: the red number of «Задачи» is the team's overdue tasks (86), not «your tasks» of «Ждут вас» (6): the tooltip and the
 * screen-reader name say what it counts, so the two numbers never read as the same thing.
 */
export const badgeTitle = (badge: BadgeKey | undefined, label: string, n: number): string =>
  badge === "overdue" && n > 0 ? tl("nav.nav.overdueTip", { label, n }) : label;
export const BADGE_LABEL: Record<BadgeKey, string> = { get inbox() { return tl("nav.nav.neprochitannyh"); }, get tasks() { return tl("common.common.zadach"); }, get overdue() { return tl("nav.nav.prosrochennyh"); }, get approvals() { return tl("nav.nav.naSoglasovanii"); }, get orders() { return tl("nav.nav.novyh"); }, get outbox() { return tl("nav.nav.kOtpravke"); }, get decisions() { return tl("nav.nav.zhdutResheniya"); } };

async function postScope(s: Scope) {
  await api("/api/scope", { method: "POST", body: { scope: s } });
}

/** Переключение бизнеса: подтверждает выбор и обновляет страницу; ошибка сети показывается тостом. */
function useScopePicker() {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<Scope | null>(null);
  const pick = useCallback(async (s: Scope) => {
    setPending(s);
    try { await postScope(s); router.refresh(); } catch (e) { toast.error(e); } finally { setPending(null); }
  }, [router, toast]);
  return { pick, pending };
}

export function ScopeSwitch({ scope, compact }: { scope: Scope; compact?: boolean }) {
  const { pick, pending } = useScopePicker();
  return (
    <div role="radiogroup" aria-label={tl("nav.nav.biznes")} className={clsx("flex rounded-[10px] bg-stone-2 p-0.5", compact ? "text-xs" : "text-small")}>
      {SCOPES.map((s) => (
        <button key={s} role="radio" aria-checked={scope === s} onClick={() => pick(s)}
          className={clsx("flex flex-1 items-center justify-center gap-1.5 rounded-[8px] px-2.5 py-1.5 font-semibold transition-colors",
            scope === s ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-ink", pending === s && "opacity-60")}>
          {s !== "all" && <BizDot biz={s} />}{SCOPE_LABEL[s]}
        </button>
      ))}
    </div>
  );
}

/** Компактный выпадающий переключатель для шапки на телефоне: одна кнопка вместо отдельной полосы. */
export function ScopeMenu({ scope }: { scope: Scope }) {
  const { pick, pending } = useScopePicker();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open]);
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const cur = scope === "all" ? null : scope;
  return (
    <div className="relative">
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
        className="flex h-10 items-center gap-1.5 rounded-[10px] border border-line bg-white px-2.5 text-small font-semibold text-ink">
        {cur ? <BizDot biz={cur} /> : <span className="flex gap-0.5"><BizDot biz="polar" /><BizDot biz="homestory" /></span>}
        {/* На телефоне «HomeStory» переносится на две строки: иначе шапка шире экрана и «Стоп всё» уезжает за край. */}
        <span className="max-sm:max-w-[44px] max-sm:text-micro max-sm:leading-tight">{scope === "homestory" ? <>Home<wbr />Story</> : SCOPE_LABEL[scope]}</span>
        <Icon name="chevron" className={clsx("h-3.5 w-3.5 text-muted transition-transform", open ? "-rotate-90" : "rotate-90")} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-menu" onClick={() => close(false)} />
          <div ref={list} id={id} role="menu" aria-label={tl("nav.nav.biznes")} className="absolute left-0 z-menu mt-2 w-56 overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-pop"
            onKeyDown={(e) => {
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
              const i = items.indexOf(document.activeElement as HTMLElement);
              if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
              if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
              if (e.key === "Tab") close(false);
            }}>
            {SCOPES.map((s) => (
              <button key={s} role="menuitemradio" aria-checked={scope === s} onClick={() => { close(); if (s !== scope) pick(s); }}
                className={clsx("flex min-h-[44px] w-full items-center gap-2.5 px-3.5 text-left text-sm hover:bg-stone", scope === s && "font-semibold", pending === s && "opacity-60")}>
                {s === "all" ? <span className="flex gap-0.5"><BizDot biz="polar" /><BizDot biz="homestory" /></span> : <BizDot biz={s} />}
                <span className="flex-1 whitespace-nowrap">{s === "all" ? tl("nav.nav.vseBiznesy") : SCOPE_LABEL[s]}</span>
                {scope === s && <Icon name="check" className="h-4 w-4 text-primary" />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

type LinkItem = Pick<NavItem, "href" | "label" | "icon" | "badge" | "only">;
function SideLink({ it, active, scope, counts }: { it: LinkItem; active: boolean; scope: Scope; counts: Counts }) {
  const n = countFor(counts, it.badge);
  return (
    <Link href={it.href} aria-current={active ? "page" : undefined} title={badgeTitle(it.badge, it.label, n)}
      className={clsx("flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-body font-medium transition-colors",
        active ? "bg-primary/[0.07] text-ink" : "text-ink-2 hover:bg-stone-2")}>
      <Icon name={it.icon} className={clsx("h-[18px] w-[18px]", active ? "text-primary" : "text-muted")} />
      <span className="min-w-0 flex-1 leading-tight">{it.label}</span>
      {it.only && scope === "all" && <BizDot biz={it.only} />}
      {it.badge && <CountBadge n={n} tone={it.badge === "overdue" ? "bad" : "ink"} label={BADGE_LABEL[it.badge]} title={badgeTitle(it.badge, it.label, n)} />}
    </Link>
  );
}

/** Пункт меню подсвечен: свой путь, дочерние пути (`match`), «К отправке» живёт под «Решениями». */
export function isNavActive(it: NavItem, path: string, tab: string | null): boolean {
  if (it.href === "/decisions" && path === "/tasks" && tab === "outbox") return true;
  if (it.href === "/tasks" && path === "/tasks" && tab === "outbox") return false;
  return isActive(path, it.href) || !!it.match?.some((m) => isActive(path, m));
}

/** Низ сайдбара: «Настройки» с подменю и выход. Общий для старого и нового меню. */
function SidebarFooter({ path, scope, user }: { path: string; scope: Scope; user: string }) {
  const inSettings = isActive(path, "/settings");
  const [subOpen, setSubOpen] = useState(true);
  return (
    <div className="mt-3 shrink-0 border-t border-line pt-3">
      <Link href="/settings" aria-current={path === "/settings" ? "page" : undefined} className={clsx("flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-body font-medium", inSettings ? "bg-primary/[0.07] text-ink" : "text-ink-2 hover:bg-stone-2")}>
        <Icon name="gear" className={clsx("h-[18px] w-[18px]", inSettings ? "text-primary" : "text-muted")} /><span className="flex-1">{tl("nav.common.nastroyki")}</span>
        {inSettings && <span role="button" tabIndex={0} aria-expanded={subOpen} aria-label={subOpen ? tl("nav.nav.svernutPodmenyuNastroek") : tl("nav.nav.razvernutPodmenyuNastroek")} className="rounded px-1 text-xs text-muted hover:text-ink"
          onClick={(e) => { e.preventDefault(); setSubOpen(!subOpen); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSubOpen(!subOpen); } }}>{subOpen ? "▾" : "▸"}</span>}
      </Link>
      {inSettings && subOpen && (
        <div className="mb-1 ml-[22px] mt-0.5 max-h-[34vh] overflow-y-auto border-l border-line pl-2">
          {SETTINGS_ITEMS.filter((s) => s.href !== "/settings" && visible(s, scope)).map((s) => {
            const a = isActive(path, s.href);
            return (
              <Link key={s.href} href={s.href} aria-current={a ? "page" : undefined}
                className={clsx("block rounded-[8px] px-2.5 py-1.5 text-small font-medium", a ? "bg-primary/[0.07] text-ink" : "text-muted hover:bg-stone-2 hover:text-ink")}>{s.label}</Link>
            );
          })}
        </div>
      )}
      <form action="/api/auth/logout" method="post">
        <button className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-body font-medium text-muted hover:bg-stone-2" aria-label={tl("nav.nav.vyyti", { user })}>
          <Icon name="logout" className="h-[18px] w-[18px]" /><span className="flex-1 truncate">{user}</span><span className="text-xs">{tl("nav.nav.vyyti2")}</span>
        </button>
      </form>
    </div>
  );
}

/** «Переезд · день N/M» — пока идёт переезд из Битрикса (только владелец; считает layout). */
function MigrationLink({ migration, path }: { migration: { day: number; total: number | null } | null | undefined; path: string }) {
  if (!migration) return null;
  const active = isActive(path, "/settings/migration");
  return (
    <Link href="/settings/migration" aria-current={active ? "page" : undefined}
      className={clsx("mt-2 flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-body font-medium transition-colors", active ? "bg-primary/[0.07] text-ink" : "text-ink-2 hover:bg-stone-2")}>
      <Icon name="order" className={clsx("h-[18px] w-[18px]", active ? "text-primary" : "text-muted")} />
      <span className="min-w-0 flex-1 leading-tight">{tl("migration.nav.title")}</span>
      <span className="num text-xs text-muted">{migration.total ? tl("migration.nav.day", { day: migration.day, total: migration.total }) : tl("migration.nav.dayOpen", { day: migration.day })}</span>
    </Link>
  );
}

export function Sidebar({ scope, counts, user, allowed, migration }: { scope: Scope; counts: Counts; user: string; allowed: NavItemId[]; migration?: { day: number; total: number | null } | null }) {
  const path = usePathname();
  const tab = useSearchParams().get("tab");
  const activeOf = (it: NavItem) => isNavActive(it, path, tab);
  return (
    <aside className="hidden w-[232px] shrink-0 border-r border-line bg-white/60 lg:block"><div className="sticky top-0 flex h-screen flex-col px-3 pb-4 pt-5">
      <Link href="/" className="mb-5 block px-2.5" aria-label={tl("nav.nav.glebProtkoNaGlavnuyu")}>
        <Wordmark scope={scope} />
      </Link>
      <div className="mb-4 px-1"><ScopeSwitch scope={scope} compact /></div>
      <nav aria-label={tl("common.common.razdely")} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {NAV_GROUPS.map((g) => {
          const items = g.items.filter((it) => allowed.includes(it.id) && visible(it, scope));
          if (!items.length) return null;
          return (
            <div key={g.title} role="group" aria-label={g.title} className="border-b border-line/70 py-2 first:pt-0 last:border-b-0">
              {items.map((it) => <SideLink key={it.href} it={it} active={activeOf(it)} scope={scope} counts={counts} />)}
            </div>
          );
        })}
        <MigrationLink migration={migration} path={path} />
      </nav>
      <SidebarFooter path={path} scope={scope} user={user} />
    </div></aside>
  );
}

export type V2Props = { role: BarKey };

/** Меню нового вида (`ui.owner_v2`, §3.1): главные пункты по роли, раскрывающееся «Ещё», «Все разделы», ⚙ внизу. */
export function SidebarV2({ scope, counts, user, allowed, role, migration }: { scope: Scope; counts: Counts; user: string; allowed: NavItemId[]; role: BarKey; migration?: { day: number; total: number | null } | null }) {
  const path = usePathname();
  const menu = menuV2(role, allowed, scope);
  const inMore = isInMoreV2(menu.more, path) || isAllSectionsActive(path);
  const [open, setOpen] = useState(inMore);
  useEffect(() => { if (inMore) setOpen(true); }, [inMore]);
  const moreId = useId();
  const allActive = isAllSectionsActive(path);
  const allLink = (
    <Link href={ALL_SECTIONS_HREF} aria-current={allActive ? "page" : undefined}
      className={clsx("flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-body font-medium transition-colors", allActive ? "bg-primary/[0.07] text-ink" : "text-ink-2 hover:bg-stone-2")}>
      <Icon name="menu" className={clsx("h-[18px] w-[18px]", allActive ? "text-primary" : "text-muted")} /><span className="flex-1 truncate">{allLabel()}</span>
    </Link>
  );
  return (
    <aside className="hidden w-[232px] shrink-0 border-r border-line bg-white/60 lg:block"><div className="sticky top-0 flex h-screen flex-col px-3 pb-4 pt-5">
      <Link href="/" className="mb-5 block px-2.5" aria-label={tl("nav.nav.glebProtkoNaGlavnuyu")}><Wordmark scope={scope} /></Link>
      <div className="mb-4 px-1"><ScopeSwitch scope={scope} compact /></div>
      <nav aria-label={tl("common.common.razdely")} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {menu.main.map((it) => <SideLink key={it.id} it={it} active={isV2Active(it, path)} scope={scope} counts={counts} />)}
        {menu.more.length > 0 ? (
          <div className="mt-2 border-t border-line/70 pt-2">
            <button type="button" aria-expanded={open} aria-controls={moreId} onClick={() => setOpen((v) => !v)}
              className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-body font-medium text-ink-2 hover:bg-stone-2 focus-visible:ring-2 focus-visible:ring-ink">
              <Icon name="chevron" className={clsx("h-[18px] w-[18px] text-muted transition-transform", open ? "rotate-90" : "")} /><span className="flex-1">{moreLabel()}</span>
            </button>
            {open && (
              <div id={moreId} className="mt-0.5 flex flex-col gap-0.5">
                {menu.more.map((it) => <SideLink key={it.id} it={it} active={isV2Active(it, path)} scope={scope} counts={counts} />)}
                {allLink}
              </div>
            )}
          </div>
        ) : <div className="mt-2 border-t border-line/70 pt-2">{allLink}</div>}
        <MigrationLink migration={migration} path={path} />
      </nav>
      <SidebarFooter path={path} scope={scope} user={user} />
    </div></aside>
  );
}

/** The wordmark carries the scope: a two-tone rule under the name in "all", one colour otherwise. */
export function Wordmark({ scope }: { scope: Scope }) {
  return (
    <span className="inline-flex flex-col leading-none">
      <span className="text-h font-bold tracking-[-0.02em] text-ink">Gleb Protko</span>
      <span className="mt-1.5 flex h-[3px] w-full overflow-hidden rounded-full">
        {scope !== "homestory" && <span className="h-full flex-1 bg-polar" />}
        {scope !== "polar" && <span className="h-full flex-1 bg-home" />}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------- палитра ⌘K

type Hit = { href: string; title: string; sub?: string; biz?: "polar" | "homestory"; kind: string; icon?: string };

const commandsFor = (scope: Scope, v2Allowed?: NavItemId[], gate?: CreateGate): Hit[] => {
  const mk = (a: Action, kind: string): Hit => ({ href: a.href, title: a.label, kind, icon: a.icon, biz: a.only });
  const create = v2Allowed ? CREATE_ACTIONS_V2 : CREATE_ACTIONS;
  const go = v2Allowed ? goActionsV2(v2Allowed, scope) : GO_ACTIONS;
  return [
    ...create.filter((a) => createAllowed(a, scope, gate)).map((a) => mk(a, tl("nav.nav.sozdat"))),
    ...go.filter((a) => visible(a, scope)).map((a) => mk(a, tl("nav.nav.pereyti"))),
  ];
};

export function CommandPalette({ open, onClose, scope, v2Allowed, gate }: { open: boolean; onClose: () => void; scope: Scope; gate?: CreateGate; /** Новое меню: список видимых разделов. Без него — прежние команды. */ v2Allowed?: NavItemId[] }) {
  const router = useRouter();
  const uid = useId();
  const listId = `${uid}-list`;
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Hit[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => { if (open) { setQ(""); setFound([]); setFailed(null); setSel(0); } }, [open]);

  const term = q.trim();
  const local = commandsFor(scope, v2Allowed, gate).filter((c) => !term || c.title.toLowerCase().includes(term.toLowerCase()) || c.kind.toLowerCase().startsWith(term.toLowerCase()));
  const hits = term.length >= 2 ? [...found, ...local] : local;

  useEffect(() => {
    if (!open || term.length < 2) { setFound([]); setLoading(false); setFailed(null); return; }
    const ctl = new AbortController();
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const j = await api<{ hits: Hit[] }>(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctl.signal });
        setFound(j.hits ?? []); setFailed(null); setSel(0); setLoading(false);
      } catch (e) {
        if ((e as { name?: string }).name === "AbortError") return;
        setFound([]); setLoading(false);
        setFailed(e instanceof Error ? e.message : tl("nav.nav.poiskNedostupen"));
      }
    }, 160);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [term, open]);

  useEffect(() => { setSel((s) => Math.min(s, Math.max(0, hits.length - 1))); }, [hits.length]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" }); }, [sel]);

  const go = (h: Hit) => { onClose(); router.push(h.href); };
  const status = loading ? tl("nav.nav.ischu") : failed ? failed : hits.length ? tl("nav.nav.naydeno", { length: hits.length }) : tl("nav.nav.nichegoNeNaydeno");

  return (
    <Dialog open={open} onClose={onClose} title={tl("nav.nav.poiskIBystryeDeystviya")} hideTitle align="top" size="lg" initialFocus={input} className="max-h-[70dvh]">
      <div className="flex items-center gap-3 border-b border-line px-4 focus-within:shadow-[inset_0_-2px_0_rgb(var(--accent))]">
        <Icon name="search" className="h-5 w-5 shrink-0 text-muted" />
        <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }}
          role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-label={tl("nav.nav.poiskKlientTelefonSdelka")}
          aria-activedescendant={hits[sel] ? `${uid}-opt-${sel}` : undefined} autoComplete="off" enterKeyHint="go"
          placeholder={tl("nav.nav.klientTelefonSdelkaZakaz")}
          className="h-14 min-w-0 flex-1 bg-transparent text-body outline-none focus-visible:outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => (hits.length ? (s + 1) % hits.length : 0)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => (hits.length ? (s - 1 + hits.length) % hits.length : 0)); }
            else if (e.key === "Home" && e.ctrlKey) { e.preventDefault(); setSel(0); }
            else if (e.key === "Enter" && hits[sel]) { e.preventDefault(); go(hits[sel]); }
          }} />
        <button type="button" data-dialog-close onClick={onClose} className="kbd hidden sm:inline" aria-label={tl("nav.nav.zakrytPoisk")}>Esc</button>
        <button type="button" data-dialog-close onClick={onClose} className="btn-quiet -mr-2 sm:hidden" aria-label={tl("nav.nav.zakrytPoisk")}><Icon name="x" className="h-4 w-4" /></button>
      </div>
      <ul ref={list} id={listId} role="listbox" aria-label={tl("nav.nav.rezultaty")} className="max-h-[50vh] overflow-y-auto py-2">
        {hits.map((h, i) => (
          <li key={h.href + h.title + i} id={`${uid}-opt-${i}`} data-i={i} role="option" aria-selected={sel === i}
            onMouseMove={() => sel !== i && setSel(i)} onClick={() => go(h)}
            className={clsx("flex min-h-[44px] cursor-pointer items-center gap-3 px-4 py-2 text-sm", sel === i && "bg-stone")}>
            {h.icon && <Icon name={h.icon} className="h-4 w-4 shrink-0 text-muted" />}
            <span className="w-20 shrink-0 text-xs text-muted">{i > 0 && hits[i - 1].kind === h.kind ? "" : h.kind}</span>
            <span className="min-w-0 flex-1 truncate font-medium">{h.title}</span>
            {h.sub && <span className="hidden max-w-[40%] truncate text-xs text-muted sm:inline">{h.sub}</span>}
            {h.biz && <BizDot biz={h.biz} />}
          </li>
        ))}
      </ul>
      <div role="status" aria-live="polite" className={clsx("px-4 pb-2 text-center text-sm", hits.length && !failed ? "sr-only" : "py-4 text-muted")}>
        {status}{!hits.length && !loading && !failed && tl("nav.nav.poprobuyteNomerTelefonaIli")}
      </div>
      <div className="hidden items-center gap-4 border-t border-line bg-stone/60 px-4 py-2 text-xs text-muted sm:flex">
        <span><span className="kbd">↑</span> <span className="kbd">↓</span>{tl("nav.nav.vybrat")}</span>
        <span><span className="kbd">Enter</span>{tl("nav.nav.otkryt")}</span>
        <span><span className="kbd">Esc</span>{tl("nav.nav.zakryt")}</span>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- шапка и меню «Создать»

function CreateMenu({ scope, open, setOpen, hideButtonOnPhone, v2, gate }: { scope: Scope; open: boolean; setOpen: (v: boolean) => void; hideButtonOnPhone?: boolean; v2?: boolean; gate?: CreateGate }) {
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const [phone, setPhone] = useState(false);
  useEffect(() => { if (open) setPhone(window.matchMedia("(max-width: 639px)").matches); }, [open]);
  const all = (v2 ? CREATE_ACTIONS_V2 : CREATE_ACTIONS).filter((a) => createAllowed(a, scope, gate));
  const items = all.filter((a) => !a.more);
  const extra = all.filter((a) => a.more);
  useEffect(() => { if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(); else setMore(false); }, [open]);
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const row = (c: Action) => (
    <Link key={c.href} role="menuitem" href={c.href} onClick={() => setOpen(false)} className="flex min-h-[48px] items-center gap-2.5 px-3.5 py-2 text-sm hover:bg-stone focus-visible:bg-stone sm:min-h-[44px]">
      <Icon name={c.icon} className="h-4 w-4 shrink-0 text-muted" /><span className="flex-1">{c.label}</span>
      {c.only && scope === "all" && <BizDot biz={c.only} />}
    </Link>
  );
  return (
    <div className="relative">
      <button ref={btn} onClick={() => setOpen(!open)} className={clsx("btn-primary min-h-[44px]", hideButtonOnPhone && "max-sm:hidden")} aria-expanded={open} aria-haspopup="menu" aria-label={tl("nav.nav.sozdat")}>
        <Icon name="plus" className="h-4 w-4" /><span className="hidden sm:inline">{tl("nav.nav.sozdat")}</span>
      </button>
      {open && (() => { const panel = (
        <>
          <div className="fixed inset-0 z-menu max-sm:bg-ink/30" onClick={() => close(false)} />
          <div ref={menu} role="menu" aria-label={tl("nav.nav.sozdat")} className="absolute right-0 z-menu mt-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-pop max-sm:fixed max-sm:bottom-0 max-sm:left-0 max-sm:right-0 max-sm:mt-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
            onKeyDown={(e) => {
              const els = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
              const i = els.indexOf(document.activeElement as HTMLElement);
              if (e.key === "ArrowDown") { e.preventDefault(); els[(i + 1) % els.length].focus(); }
              else if (e.key === "ArrowUp") { e.preventDefault(); els[(i - 1 + els.length) % els.length].focus(); }
              else if (e.key === "Home") { e.preventDefault(); els[0].focus(); }
              else if (e.key === "End") { e.preventDefault(); els[els.length - 1].focus(); }
              else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
              else if (e.key === "Tab") close(false);
            }}>
            <div className="px-3.5 pb-1 pt-1 text-xs font-medium text-muted sm:hidden">{tl("nav.nav.sozdat")}</div>
            {items.map(row)}
            {extra.length > 0 && (more ? extra.map(row) : <button type="button" role="menuitem" className="flex min-h-[48px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-muted hover:bg-stone sm:min-h-[44px]" onClick={() => setMore(true)}><span className="h-4 w-4 shrink-0 text-center">…</span>{v2 ? tl("nav.nav.escheSchetRashodRassylka") : tl("nav.nav.escheRassylkaPost")}</button>)}
            <div className="hidden border-t border-line px-3.5 pb-1 pt-2 text-xs text-muted sm:block">{tl("nav.nav.goryachayaKlavisha")}<span className="kbd">C</span></div>
          </div>
        </>
      ); return phone ? createPortal(panel, document.body) : panel; })()}
    </div>
  );
}

/** Круглая кнопка «Создать» в зоне большого пальца: только телефон, на «Сегодня» и в списках («Переписка», «Задачи»). В карточке её нет. */
const FAB_PATHS = ["/", "/inbox", "/tasks"];

/** Что шапка рисует дополнительно при `ui.owner_v2` (§4.1). Данные собирает layout на сервере. */
export type TopBarV2 = { allowed: NavItemId[]; user: string; ai: AiStatusModel | null; showStop: boolean; /** в нижней панели есть слот «+» */ plusInBar: boolean };
/** Нижняя панель просит открыть «Создать» (слот «+»). */
export const OPEN_CREATE_EVENT = "gp:open-create";

export function TopBar({ scope, v2, gate, waitingN }: { scope: Scope; v2?: TopBarV2; /** flags/rights for gated «Создать» entries (video) */ gate?: CreateGate; /** Round 6: «Ждут вас» counted on the server — the number is there in the first paint */ waitingN?: number }) {
  const { pick } = useScopePicker();
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const pathname = usePathname();
  const fab = v2 ? false : FAB_PATHS.includes(pathname);
  const onKey = useCallback((e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const typing = target.closest("input, textarea, select, [contenteditable=true]");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); return; }
    if ((e.metaKey || e.ctrlKey) && ["1", "2", "3"].includes(e.key)) { e.preventDefault(); void pick(SCOPES[Number(e.key) - 1]); return; }
    if (!typing && e.key === "c" && !e.metaKey && !e.ctrlKey && !e.altKey && !document.querySelector("[data-modal-layer]")) setMenu(true);
  }, [pick]);
  useEffect(() => { window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onKey]);
  useEffect(() => {
    if (!v2) return;
    const open = () => setMenu(true);
    window.addEventListener(OPEN_CREATE_EVENT, open);
    return () => window.removeEventListener(OPEN_CREATE_EVENT, open);
  }, [v2]);
  return (
    <>
      <div className="sticky top-0 z-menu flex h-14 items-center gap-2 border-b border-line bg-stone/90 px-3 backdrop-blur sm:gap-3 md:px-6">
        {v2 && <Link href={ALL_SECTIONS_HREF} className="btn-quiet -ml-1 min-h-[44px] px-2 lg:hidden" aria-label={tl("nav.nav.vseRazdelyINastroyki", { morelabel: moreLabel() })}><Icon name="menu" /></Link>}
        <Link href="/" className={clsx("shrink-0 lg:hidden", v2 && "max-sm:hidden")} aria-label={tl("nav.nav.glebProtkoNaGlavnuyu")}><Wordmark scope={scope} /></Link>
        <button onClick={() => setPalette(true)} className="hidden h-9 max-w-md flex-1 items-center gap-2 rounded-[10px] border border-line bg-white px-3 text-sm text-muted hover:border-ink/20 focus-visible:ring-2 focus-visible:ring-ink md:flex">
          <Icon name="search" className="h-4 w-4" /><span className="flex-1 text-left">{v2 ? tl("nav.nav.nayti") : tl("nav.nav.naytiKlientaSdelkuZakaz")}</span><span className="kbd">⌘K</span>
        </button>
        <div className="flex-1 md:hidden" />
        <div className="hidden md:block lg:hidden"><ScopeSwitch scope={scope} compact /></div>
        <div className="md:hidden"><ScopeMenu scope={scope} /></div>
        <button onClick={() => setPalette(true)} className="btn-quiet min-h-[44px] md:hidden" aria-label={tl("nav.nav.nayti")}><Icon name="search" /></button>
        {v2?.ai && <AiStatus model={v2.ai} />}
        {v2?.showStop && <StopAllButton />}
        <DecisionsQuick initialN={waitingN} />
        <CreateMenu scope={scope} open={menu} setOpen={setMenu} hideButtonOnPhone={v2 ? v2.plusInBar : fab} v2={!!v2} gate={gate} />
        {v2 && <Link href="/settings/profile" className="hidden rounded-full focus-visible:ring-2 focus-visible:ring-ink md:block" aria-label={tl("nav.nav.profil", { user: v2.user })}><Avatar name={v2.user || "?"} size={32} /></Link>}
      </div>
      {fab && !menu && <button type="button" onClick={() => setMenu(true)} aria-label={tl("nav.nav.sozdat")} aria-haspopup="menu" className="fixed right-4 z-fab flex h-14 w-14 items-center justify-center rounded-full bg-primary text-white shadow-pop sm:hidden" style={{ bottom: "calc(72px + env(safe-area-inset-bottom))" }}><Icon name="plus" className="h-6 w-6" /></button>}
      <CommandPalette open={palette} onClose={() => setPalette(false)} scope={scope} v2Allowed={v2?.allowed} gate={gate} />
    </>
  );
}

// ---------------------------------------------------------------------------- нижняя навигация (телефон)

type MobileItem = { href: string; label: string; icon: string; badge?: BadgeKey; tone?: "bad" | "ink"; label2?: string; match?: string[]; id: string };

/** Ярлыки нижней панели: короче, чем в сайдбаре. */
const BAR_ITEMS: Record<NavItemId | "camera", Omit<MobileItem, "id">> = {
  today: { href: "/", get label() { return tl("nav.common.segodnya"); }, icon: "sun" },
  decisions: { href: "/decisions", get label() { return tl("nav.common.resheniya"); }, icon: "decide", badge: "decisions", tone: "ink", match: ["/decisions"] },
  inbox: { href: "/inbox", get label() { return tl("nav.common.perepiska"); }, icon: "chat", badge: "inbox", tone: "bad" },
  tasks: { href: "/tasks", get label() { return tl("common.common.zadachi"); }, icon: "task", badge: "overdue", tone: "bad" },
  clients: { href: "/crm/contacts", get label() { return tl("common.common.klienty"); }, icon: "users", match: ["/crm"] },
  orders: { href: "/orders", get label() { return tl("nav.common.zakazy"); }, icon: "order", badge: "orders", tone: "ink" },
  bookings: { href: "/bookings", get label() { return tl("nav.common.zapisi"); }, icon: "drop" },
  money: { href: "/finance", get label() { return tl("common.common.dengi"); }, icon: "euro" },
  marketing: { href: "/marketing", get label() { return tl("nav.common.marketing"); }, icon: "megaphone", badge: "approvals", tone: "ink", match: ["/marketing", "/content", "/campaigns", "/ads"] },
  lab: { href: "/lab", get label() { return tl("nav.common.chtoPoprobovat"); }, icon: "flask" },
  autopilot: { href: "/autopilot", get label() { return tl("common.common.avtopilot"); }, icon: "autopilot" },
  settings: { href: "/settings", get label() { return tl("nav.common.nastroyki"); }, icon: "gear" },
  // новое меню (`ui.owner_v2`) рисует их сама (`MobileNavV2`); здесь только чтобы запись была полной
  ai: { href: "/autopilot", get label() { return tl("common.common.ii"); }, icon: "autopilot" },
  content: { href: "/content/plan", get label() { return tl("common.common.kontent"); }, icon: "image" },
  ads: { href: "/marketing", get label() { return tl("common.common.reklama"); }, icon: "megaphone" },
  // Камера мастера: волна 1B превратит ссылку в съёмку и лист «К чему?». Пока открывает задачи с параметром.
  camera: { href: "/tasks?camera=1", get label() { return tl("nav.nav.kamera"); }, icon: "camera" },
};

export function MobileNav({ counts, scope, allowed, bar }: { counts: Counts; scope: Scope; allowed: NavItemId[]; bar: BarKey }) {
  const path = usePathname();
  const sp = useSearchParams();
  // На экране карточки (и когда открыта панель ?open=) нижняя навигация скрыта: там своя панель действий.
  if (isCardPath(path) || sp.get("open")) return null;
  const tab = sp.get("tab");
  const ids = BOTTOM_BAR[bar].filter((id) => id === "camera" || (allowed.includes(id) && visible({ only: id === "orders" ? "homestory" : id === "bookings" ? "polar" : undefined }, scope)));
  const items: MobileItem[] = ids.map((id) => ({ id, ...BAR_ITEMS[id] }));
  const shown = new Set<string>(ids);
  // «Ещё» помечается точкой, если среди скрытых за ним пунктов есть что-то требующее внимания.
  const moreN = (shown.has("decisions") ? 0 : countFor(counts, "decisions")) + (shown.has("tasks") ? 0 : counts.overdue) + (shown.has("inbox") ? 0 : counts.inbox) + (shown.has("orders") ? 0 : counts.orders);
  const isOn = (it: MobileItem) => it.id === "decisions" && path === "/tasks" && tab === "outbox" ? true : it.id === "tasks" && tab === "outbox" ? false : isActive(path, it.href.split("?")[0]) || !!it.match?.some((m) => isActive(path, m));
  const anyActive = items.some(isOn);
  const all = [...items, { id: "more", href: "/more", label: tl("common.common.esche"), icon: "menu", tone: "ink" as const, label2: tl("nav.nav.trebuyutVnimaniya") } as MobileItem];
  return (
    <nav aria-label={tl("nav.nav.bystrayaNavigaciya")} data-bottom-nav style={{ gridTemplateColumns: `repeat(${all.length}, minmax(0, 1fr))` }}
      className="fixed inset-x-0 bottom-0 z-sheet grid border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      {all.map((it) => {
        const active = it.id === "more" ? path.startsWith("/more") || !anyActive : isOn(it);
        const n = it.id === "more" ? moreN : countFor(counts, it.badge);
        const label2 = it.id === "more" ? tl("nav.nav.trebuyutVnimaniya") : it.badge ? BADGE_LABEL[it.badge] : "";
        return (
          <Link key={it.id} href={it.href} aria-current={active ? "page" : undefined}
            className={clsx("relative flex min-h-[56px] flex-col items-center justify-center gap-1 text-micro font-semibold", active ? "text-primary" : "text-muted")}>
            <Icon name={it.icon} />
            {it.label}
            {it.id === "more" && n > 0 && <span className="absolute left-[calc(50%+8px)] top-2 h-2.5 w-2.5 rounded-full bg-bad"><span className="sr-only">{n} {label2}</span></span>}
            {it.id !== "more" && n > 0 && <span className={clsx("num absolute left-[calc(50%+6px)] top-1.5 rounded-full px-1.5 text-micro text-white", it.tone === "bad" ? "bg-bad" : "bg-ink")}>{n > 99 ? "99+" : n}<span className="sr-only"> {label2}</span></span>}
          </Link>
        );
      })}
    </nav>
  );
}

/** Нижняя панель нового вида (§3.1, §3.2): пять слотов по должности; «+» открывает «Создать» из шапки. */
export function MobileNavV2({ counts, scope, allowed, role }: { counts: Counts; scope: Scope; allowed: NavItemId[]; role: BarKey }) {
  const path = usePathname();
  const sp = useSearchParams();
  if (isCardPath(path) || sp.get("open")) return null;
  const slots = barV2(role, allowed, scope);
  const n = slots.length;
  const hidden = menuV2(role, allowed, scope).more;
  const moreN = hidden.reduce((a, it) => a + countFor(counts, it.badge), 0);
  const base = "relative flex min-h-[56px] flex-col items-center justify-center gap-1 text-micro font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink";
  return (
    <nav aria-label={tl("nav.nav.bystrayaNavigaciya")} data-bottom-nav style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
      className="fixed inset-x-0 bottom-0 z-sheet grid border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      {slots.map((slot) => {
        if (slot === "plus") return (
          <button key="plus" type="button" aria-haspopup="menu" aria-label={tl("nav.nav.sozdat")} onClick={() => window.dispatchEvent(new Event(OPEN_CREATE_EVENT))} className={base}>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-white shadow-pop"><Icon name="plus" /></span>
          </button>
        );
        if (slot === "camera") return <Link key="camera" href={BAR_ITEMS.camera.href} className={clsx(base, "text-muted")}><Icon name="camera" />{BAR_ITEMS.camera.label}</Link>;
        if (slot === "more") {
          const on = isAllSectionsActive(path);
          return (
            <Link key="more" href={ALL_SECTIONS_HREF} aria-current={on ? "page" : undefined} className={clsx(base, on ? "text-primary" : "text-muted")}>
              <Icon name="menu" />{moreLabel()}
              {moreN > 0 && <span className="absolute left-[calc(50%+8px)] top-2 h-2.5 w-2.5 rounded-full bg-bad"><span className="sr-only">{tl("nav.nav.trebuyutVnimaniya2", { moreN })}</span></span>}
            </Link>
          );
        }
        const it: V2Item = V2_ITEMS[slot];
        const active = isV2Active(it, path);
        const c = countFor(counts, it.badge);
        return (
          <Link key={slot} href={it.href} aria-current={active ? "page" : undefined} className={clsx(base, active ? "text-primary" : "text-muted")}>
            <Icon name={it.icon} />{V2_BAR_LABEL[slot] ?? it.label}
            {it.badge && c > 0 && <span className={clsx("num absolute left-[calc(50%+6px)] top-1.5 rounded-full px-1.5 text-micro text-white", it.badge === "overdue" ? "bg-bad" : "bg-ink")}>{c > 99 ? "99+" : c}<span className="sr-only"> {BADGE_LABEL[it.badge]}</span></span>}
          </Link>
        );
      })}
    </nav>
  );
}
