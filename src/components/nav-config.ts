/** Единый список разделов и быстрых действий: сайдбар, /more, меню «Создать» и палитра берут его отсюда. */
/** Клиентский файл: типы id и ключей панели дублируют `lib/nav-role.ts` (тот тянет серверный `can()`). */
export type NavItemId = "today" | "decisions" | "inbox" | "tasks" | "clients" | "orders" | "bookings" | "money" | "marketing" | "lab" | "autopilot" | "settings" | "ai" | "content" | "ads";
export type BarKey = "owner" | "admin" | "manager" | "master" | "smm" | "viewer";
import type { SectionTab } from "./ui/section-tabs";
import { t as tl } from "@/i18n";

export type Scope = "all" | "polar" | "homestory";
export type Counts = { inbox: number; tasks: number; overdue: number; approvals: number; orders: number; outbox: number; /** «Ждут меня» в Решениях (1C), личный. */ decisions?: number };
export type Biz = "polar" | "homestory";

/** Бейдж пункта: ключ счётчика или «решения» (= к отправке + контент на согласовании, пока 1C не даст свой счёт). */
export type BadgeKey = keyof Counts | "decisions";
export type NavItem = {
  id?: NavItemId; href: string; label: string; icon: string; badge?: BadgeKey; only?: Biz;
  /** вкладка /tasks?tab=… */ tab?: string;
  /** Пути, на которых пункт подсвечен (по префиксу), кроме собственного href. */
  match?: string[];
  /** Короткое описание для «Ещё» на телефоне. */
  hint?: string;
};

export const countFor = (c: Counts, k: BadgeKey | undefined): number => (!k ? 0 : k === "decisions" ? (c.decisions ?? c.outbox + c.approvals) : c[k] ?? 0);

/** Меню (SPEC §1.2): три группы + «Настройки» внизу. URL существующих страниц не переименованы. */
export const NAV_GROUPS: { title: string; items: (NavItem & { id: NavItemId })[] }[] = [
  { get title() { return tl("nav.navConfig.kazhdyyDen"); }, items: [
    { id: "today", href: "/", get label() { return tl("nav.common.segodnya"); }, icon: "sun" },
    { id: "decisions", href: "/decisions", get label() { return tl("nav.common.resheniya"); }, icon: "decide", badge: "decisions", match: ["/decisions"] },
    { id: "inbox", href: "/inbox", get label() { return tl("nav.common.perepiska"); }, icon: "chat", badge: "inbox" },
    { id: "tasks", href: "/tasks", get label() { return tl("common.common.zadachi"); }, icon: "task", badge: "overdue" },
  ] },
  { get title() { return tl("nav.navConfig.klientyIDengi"); }, items: [
    { id: "clients", href: "/crm/contacts", get label() { return tl("common.common.klienty"); }, icon: "users", match: ["/crm"] },
    { id: "orders", href: "/orders", get label() { return tl("nav.common.zakazy"); }, icon: "order", badge: "orders", only: "homestory" },
    { id: "bookings", href: "/bookings", get label() { return tl("nav.common.zapisi"); }, icon: "drop", only: "polar" },
    { id: "money", href: "/finance", get label() { return tl("common.common.dengi"); }, icon: "euro" },
    { id: "marketing", href: "/marketing", get label() { return tl("nav.common.marketing"); }, icon: "megaphone", badge: "approvals", match: ["/marketing", "/content", "/campaigns", "/ads", "/feedback"] },
    { id: "lab", href: "/lab", get label() { return tl("nav.navConfig.laboratoriya"); }, icon: "flask" },
  ] },
  { get title() { return tl("nav.navConfig.sistema"); }, items: [
    { id: "autopilot", href: "/autopilot", get label() { return tl("common.common.avtopilot"); }, icon: "autopilot" },
  ] },
];
export const SETTINGS_NAV: NavItem & { id: NavItemId } = { id: "settings", href: "/settings", get label() { return tl("nav.common.nastroyki"); }, icon: "gear" };

/** Пути карточек: на телефоне нижняя навигация там скрыта (SPEC §1.3). Списки и формы создания — не карточки. */
const NOT_CARD = new Set(["new", "day", "estimates", "passes", "print", "studio", "calendar", "approvals", "posts"]);
export function isCardPath(path: string): boolean {
  if (/^\/orders\/estimates\/(?!prices)[^/]+/.test(path)) return true; // the estimate editor is a card; the list keeps the bottom nav
  const m = /^\/(orders|crm\/contacts|crm\/deals|tasks|inbox|lab|campaigns|content\/posts|bookings)\/([^/]+)/.exec(path);
  return !!m && !NOT_CARD.has(m[2]);
}

/** Вкладки разделов поверх существующих URL (0B.5). Панель рисуется, только если путь — одна из страниц `show`. */
export type Section = { id: string; label: string; tabs: SectionTab[]; show: string[]; /** Страницы с этим префиксом тоже показывают панель (M0-3: `/marketing/**`, `/ads/**`). */ showPrefix?: string[]; only?: Biz };
export const SECTIONS: Section[] = [
  { id: "clients", get label() { return tl("common.common.klienty"); }, tabs: [{ href: "/crm/contacts", get label() { return tl("nav.navConfig.lyudi"); } }, { href: "/crm/leads", get label() { return tl("inbox.leads.title"); } }, { href: "/crm/deals", get label() { return tl("nav.navConfig.sdelki"); } }], show: ["/crm/contacts", "/crm/leads", "/crm/deals"] },
  { id: "orders", get label() { return tl("nav.common.zakazy"); }, only: "homestory", tabs: [{ href: "/orders", get label() { return tl("nav.navConfig.doska"); } }, { href: "/orders/day", get label() { return tl("nav.navConfig.vyezdy"); } }, { href: "/orders/estimates", get label() { return tl("estimates.ui.title"); } }], show: ["/orders", "/orders/day", "/orders/estimates"] },
  { id: "bookings", get label() { return tl("nav.common.zapisi"); }, only: "polar", tabs: [{ href: "/bookings", get label() { return tl("nav.navConfig.den"); } }, { href: "/bookings/passes", get label() { return tl("nav.navConfig.abonementy"); } }], show: ["/bookings", "/bookings/passes"] },
  { id: "money", get label() { return tl("common.common.dengi"); }, tabs: [{ href: "/finance", get label() { return tl("nav.navConfig.platezhi"); } }, { href: "/finance/invoices", get label() { return tl("nav.navConfig.scheta"); }, match: ["/finance/invoices"] }, { href: "/finance/expenses", get label() { return tl("nav.navConfig.rashody"); }, match: ["/finance/expenses"] }, { href: "/finance/bank", get label() { return tl("nav.navConfig.bank"); }, match: ["/finance/bank"] },
    // wave 6B
    { href: "/finance/report", get label() { return tl("nav.navConfig.otchet"); }, match: ["/finance/report"] }, { href: "/finance/close", get label() { return tl("nav.navConfig.zakrytieMesyaca"); }, match: ["/finance/close"] }], show: ["/finance", "/finance/invoices", "/finance/expenses", "/finance/bank", "/finance/report", "/finance/close"] },
  { id: "marketing", get label() { return tl("nav.common.marketing"); }, tabs: [
    // M0-3 (12-ux-screens §1.1): Обзор · Контент · Реклама · Ассистент · Конкуренты · Защита · Рассылки · Отзывы. Новые экраны — за флагами.
    { href: "/marketing", get label() { return tl("nav.navConfig.obzor"); }, match: ["/marketing"] },
    { href: "/content", get label() { return tl("common.common.kontent"); }, match: ["/content"] },
    { href: "/ads", get label() { return tl("common.common.reklama"); }, match: ["/ads"] },
    { href: "/marketing/competitors", get label() { return tl("nav.navConfig.konkurenty"); }, flag: "ads.competitors" },
    { href: "/marketing/protect", get label() { return tl("nav.navConfig.zaschita"); }, flag: "ads.protection" },
    { href: "/campaigns", get label() { return tl("nav.navConfig.rassylki"); }, match: ["/campaigns"] },
    { href: "/feedback", get label() { return tl("nav.navConfig.otzyvy"); }, match: ["/feedback"] },
  ], show: ["/content", "/content/calendar", "/content/approvals", "/content/posts", "/campaigns", "/ads", "/feedback", "/marketing"], showPrefix: ["/marketing/", "/ads/"] },
];
export function sectionFor(path: string): Section | null {
  const s = SECTIONS.find((x) => x.show.includes(path) || x.showPrefix?.some((p) => path.startsWith(p)));
  return s && s.tabs.length > 1 ? s : null; // одна вкладка — не вкладки
}

export const SETTINGS_ITEMS: NavItem[] = [
  { href: "/settings/profile", get label() { return tl("nav.navConfig.profil"); }, icon: "users" },
  { href: "/settings", get label() { return tl("nav.navConfig.obschie"); }, icon: "gear" },
  { href: "/settings#rules", get label() { return tl("nav.navConfig.avtozadachi"); }, icon: "check" },
  { href: "/settings/templates", get label() { return tl("nav.navConfig.shablonyZadach"); }, icon: "check" },
  { href: "/settings/team", get label() { return tl("team.page.title"); }, icon: "users" },
  { href: "/settings/routing", get label() { return tl("inbox.routing.title"); }, icon: "chat" },
  { href: "/settings/channels", get label() { return tl("channels.page.title"); }, icon: "inbox" },
  { href: "/settings/migration", get label() { return tl("migration.page.title"); }, icon: "check" },
  { href: "/settings/integrations", get label() { return tl("nav.navConfig.socseti"); }, icon: "chat" },
  { href: "/settings/catalog", get label() { return tl("nav.navConfig.katalogICeny"); }, icon: "order", only: "homestory" },
  { href: "/settings/schedule", get label() { return tl("nav.navConfig.raspisaniePolar"); }, icon: "calendar", only: "polar" },
  { href: "/settings/company", get label() { return tl("nav.navConfig.rekvizity"); }, icon: "note" },
  { href: "/settings/data", get label() { return tl("nav.navConfig.dannye"); }, icon: "inbox" },
];

export const visible = (it: { only?: Biz }, scope: Scope) => !it.only || scope === "all" || scope === it.only;

/** Что создаём. Ссылки — контракт URL с пакетами A/B/C. */
export type Action = { href: string; label: string; icon: string; only?: Biz; hint?: string; /** второй уровень меню «Создать» (раздел «Ещё») */ more?: boolean;
  /** feature flag the entry needs (`content.video`) */ flag?: string; /** `can()` action the person needs in at least one business (`content.write`) */ action?: string };
/** What the server lets the create menu show: the flags that are on and the actions the person may do. Without it, gated entries stay hidden. */
export type CreateGate = { flags: string[]; actions: string[] };
export const createAllowed = (a: Action, scope: Scope, gate?: CreateGate) =>
  visible(a, scope) && (!a.flag || !!gate?.flags.includes(a.flag)) && (!a.action || !!gate?.actions.includes(a.action));
export const CREATE_ACTIONS: Action[] = [
  { href: "/inbox/new", get label() { return tl("nav.navConfig.zayavkaZvonok"); }, icon: "chat", get hint() { return tl("nav.common.perepiska"); } },
  { href: "/finance?pay=1", get label() { return tl("nav.navConfig.oplata"); }, icon: "euro" },
  { href: "/tasks?new=1", get label() { return tl("nav.navConfig.zadacha"); }, icon: "task" },
  { href: "/crm/contacts?new=1", get label() { return tl("nav.navConfig.klient"); }, icon: "users" },
  { href: "/crm/deals?new=1", get label() { return tl("nav.navConfig.sdelka"); }, icon: "deal" },
  { href: "/orders/new", get label() { return tl("nav.navConfig.zakazHomestory"); }, icon: "order", only: "homestory" },
  { href: "/bookings/new", get label() { return tl("nav.navConfig.zapisPolar"); }, icon: "drop", only: "polar" },
  // P1-17: a video from the phone — montage or only captions — opens the new-video start with that path chosen
  { href: "/content/video?mode=montage", get label() { return tl("content.wp4.create.montage"); }, icon: "reel", flag: "content.video", action: "content.write", get hint() { return tl("content.wp4.create.montageHint"); } },
  { href: "/content/video?mode=captions", get label() { return tl("content.wp4.create.captions"); }, icon: "reel", flag: "content.video", action: "content.write", get hint() { return tl("content.wp4.create.captionsHint"); } },
  // owner 13.12: a carousel — pick photos, say what to do, one button — the ONE carousel screen
  { href: "/content/carousel/new", get label() { return tl("content.carBrief.createCarousel"); }, icon: "carousel", flag: "content.plan", action: "content.write", get hint() { return tl("content.carBrief.createCarouselHint"); } },
  { href: "/content/studio?new=1", get label() { return tl("nav.navConfig.postIliStoris"); }, icon: "image", more: true },
  { href: "/campaigns/new", get label() { return tl("nav.navConfig.rassylka"); }, icon: "megaphone", more: true },
];

export const GO_ACTIONS: Action[] = [
  { href: "/", get label() { return tl("nav.common.segodnya"); }, icon: "sun" },
  { href: "/decisions", get label() { return tl("nav.common.resheniya"); }, icon: "decide" },
  { href: "/inbox", get label() { return tl("nav.common.perepiska"); }, icon: "chat" },
  { href: "/tasks", get label() { return tl("nav.navConfig.moiZadachi"); }, icon: "task" },
  { href: "/decisions?kind=outbox", get label() { return tl("nav.navConfig.kOtpravke"); }, icon: "send" },
  { href: "/crm/deals", get label() { return tl("nav.navConfig.sdelki"); }, icon: "deal" },
  { href: "/orders", get label() { return tl("nav.navConfig.zakazyHomestory"); }, icon: "order", only: "homestory" },
  { href: "/bookings", get label() { return tl("nav.navConfig.zapisiPolar"); }, icon: "drop", only: "polar" },
  { href: "/finance", get label() { return tl("common.common.dengi"); }, icon: "euro" },
  { href: "/analytics", get label() { return tl("nav.navConfig.vseCifry"); }, icon: "chart" },
  { href: "/autopilot", get label() { return tl("common.common.avtopilot"); }, icon: "autopilot" },
  { href: "/content/approvals", get label() { return tl("nav.navConfig.postyKResheniyu"); }, icon: "image" },
  { href: "/settings", get label() { return tl("nav.common.nastroyki"); }, icon: "gear" },
];

/** Нижняя панель телефона по должности (SPEC §1.3). Пятый слот «Ещё» добавляется всегда. «Камера» — слот мастера (волна 1B: «К чему?» → тег → вложение). */
export const BOTTOM_BAR: Record<BarKey, (NavItemId | "camera")[]> = {
  owner: ["today", "decisions", "inbox", "tasks"],
  admin: ["today", "bookings", "inbox", "tasks"],
  manager: ["today", "orders", "inbox", "tasks"],
  master: ["today", "tasks", "orders", "camera"],
  smm: ["today", "marketing", "decisions", "tasks"],
  viewer: ["today", "decisions", "tasks"],
};

// ---- wave 5 «Контент» (package A owns these lists; packages B/D/E/F/V append their tab at the END, with a feature flag).
/** A tab that appears only when its feature flag (`src/lib/auth/flags.ts`) is on. No flag = always visible. */
export type FlaggedTab = { href: string; label: string; flag?: string; match?: string[]; /** shown under «Ещё ▾» of the tab row, not in the row itself */ more?: boolean;
  /** owner 14.12: a visible action button at the right end of the tab row («+ Новый пост»), never inside «Ещё ▾» */ cta?: boolean };
/** Tabs of «Маркетинг → Контент» (SOCIAL-ASSIST-PORT §4.8). Existing URLs first, in the agreed order. */
export const CONTENT_TABS: FlaggedTab[] = [
  // redesign 13.12 (stage 1) + 14.12: the main path — План · Посты · Материалы · Монтаж and «+ Новый пост» at the right end; the rest sits under «Ещё ▾» (every route still works)
  { href: "/content/plan", get label() { return tl("nav.navConfig.plan"); }, flag: "content.plan" },
  { href: "/content/library", get label() { return tl("nav.navConfig.biblioteka"); }, flag: "content.library" },
  { href: "/content/pool", get label() { return tl("nav.navConfig.materialy"); }, flag: "marketing.pool" },
  { href: "/content/video", get label() { return tl("content.wp4.nav.montage"); }, flag: "content.video" },
  // owner 14.12: «+ Новый пост» is a visible button at the right end of the row (the all-formats creation screen, formerly «Новый пост (все форматы)» under «Ещё»)
  { href: "/content/studio", get label() { return tl("nav.navConfig.newPost"); }, cta: true },
  { href: "/content/queue", get label() { return tl("nav.navConfig.ochered"); }, flag: "content.queue", more: true },
  { href: "/content/threads", get label() { return tl("nav.navConfig.lentaThreads"); }, flag: "content.plan", more: true },
  { href: "/content/knowledge", get label() { return tl("nav.navConfig.znaniya"); }, flag: "content.knowledge", more: true },
  { href: "/content/trends", get label() { return tl("nav.navConfig.trendy"); }, flag: "content.trends", more: true },
  { href: "/content/seo", label: "SEO", flag: "content.seo", more: true },
];
/** Tabs of «Маркетинг → Реклама» (package F builds the pages; `/ads` exists). */
export const ADS_TABS: FlaggedTab[] = [
  { href: "/ads", get label() { return tl("nav.navConfig.itog"); } },
  { href: "/ads/analysis", get label() { return tl("nav.navConfig.analiz"); }, flag: "ads.analysis" },
  // M0-3: кабинеты (экраны за флагами, по умолчанию выключены); вторая строка «Meta · Google · Анализ · История» (12-ux-screens §1.1)
  { href: "/ads/meta", label: "Meta", flag: "ads.meta" },
  { href: "/ads/google", label: "Google", flag: "ads.google" },
  // M1-8: «Деньги маркетинга» (месяц в деньгах, НДС, темп, источники)
  { href: "/ads/money", get label() { return tl("common.common.dengi"); }, flag: "ads.funnel" },
  // M6: «Сквозная воронка» (цена каждого шага, «Без привязки», три числа, сверка)
  { href: "/ads/funnel", get label() { return tl("nav.navConfig.voronka"); }, flag: "ads.attribution" },
];
export const visibleTabs = (tabs: FlaggedTab[], features: Record<string, boolean> | undefined): FlaggedTab[] =>
  tabs.filter((t) => !t.flag || features?.[t.flag] === true);

// ============================================================================ ui.owner_v2 (SPEC §3.1, §3.2, §3.5)
// Новое меню живёт рядом со старым: флаг выключен — всё выше работает как раньше. Файл клиентский: без серверного `can()`,
// права приходят готовыми (`allowed` из `lib/nav-role.ts`, а для строк «Все разделов» — функция `canDo`).

export type V2Id = "today" | "clients" | "money" | "ai" | "content" | "ads" | "tasks" | "bookings" | "orders";
export type V2Item = {
  id: V2Id; href: string; label: string; icon: string; badge?: BadgeKey; only?: Biz; hint?: string;
  /** Пути, на которых пункт подсвечен (по префиксу), кроме собственного href. */
  match: string[];
  /** Ключ прав из `can("nav.*")`. Ключи `nav.ai/content/ads` заведены П9 (`can.ts`). */
  needs: NavItemId;
};

/** Названия — §3.5. */
export const V2_ITEMS: Record<V2Id, V2Item> = {
  today: { id: "today", href: "/", get label() { return tl("nav.common.segodnya"); }, icon: "sun", badge: "decisions", match: ["/decisions"], needs: "today", get hint() { return tl("nav.navConfig.chtoZhdetVashegoResheniya"); } },
  clients: { id: "clients", href: "/inbox", get label() { return tl("common.common.klienty"); }, icon: "users", badge: "inbox", match: ["/inbox", "/crm/contacts", "/crm/leads"], needs: "clients", get hint() { return tl("nav.navConfig.zayavkiPerepiskaVseKlienty"); } },
  money: { id: "money", href: "/finance/report", get label() { return tl("common.common.dengi"); }, icon: "euro", match: ["/finance"], needs: "money", get hint() { return tl("nav.navConfig.itogMesyacaPlatezhiScheta"); } },
  ai: { id: "ai", href: "/autopilot", get label() { return tl("common.common.chtoSdelalIi"); }, icon: "autopilot", match: ["/autopilot"], needs: "ai", get hint() { return tl("nav.navConfig.zhurnalIChtoDovereno"); } },
  content: { id: "content", href: "/content/plan", get label() { return tl("common.common.kontent"); }, icon: "image", match: ["/content"], needs: "content", get hint() { return tl("nav.navConfig.planMaterialyOpublikovano"); } },
  ads: { id: "ads", href: "/marketing", get label() { return tl("common.common.reklama"); }, icon: "megaphone", badge: "approvals", match: ["/marketing", "/ads", "/campaigns", "/feedback", "/lab"], needs: "ads", get hint() { return tl("nav.navConfig.itogObyavleniyaRassylki"); } },
  tasks: { id: "tasks", href: "/tasks", get label() { return tl("common.common.zadachi"); }, icon: "task", badge: "overdue", match: [], needs: "tasks", get hint() { return tl("nav.navConfig.moiKomandaProsrocheno"); } },
  bookings: { id: "bookings", href: "/bookings", get label() { return tl("nav.navConfig.zapisiPolar2"); }, icon: "drop", only: "polar", match: [], needs: "bookings", get hint() { return tl("nav.navConfig.denIAbonementy"); } },
  // lint-copy-allow: название из словаря 03-spec §3.5 («Ещё»)
  orders: { id: "orders", href: "/orders", get label() { return tl("nav.navConfig.zakazyISdelkiHomestory"); }, icon: "order", badge: "orders", only: "homestory", match: ["/crm/deals"], needs: "orders", get hint() { return tl("nav.navConfig.zakazySdelkiKp"); } },
};
/** Короткие подписи нижней панели (длинные не влезают в 1/5 экрана). */
export const V2_BAR_LABEL: Partial<Record<V2Id, string>> = { get bookings() { return tl("nav.common.zapisi"); }, get orders() { return tl("nav.common.zakazy"); }, get ai() { return tl("common.common.ii"); } };

export type V2Role = BarKey;
/** Меню по роли (§3.2). Владелец и исполнитель: 4 пункта + «Ещё»; остальные — свой короткий список, «Ещё» = «Все разделы». */
export const MENU_V2: Record<V2Role, { main: V2Id[]; more: V2Id[] }> = {
  owner: { main: ["today", "clients", "money", "ai"], more: ["content", "ads", "tasks", "bookings", "orders"] },
  manager: { main: ["today", "clients", "orders", "tasks", "money"], more: [] },
  admin: { main: ["today", "bookings", "clients", "tasks"], more: [] },
  master: { main: ["today", "tasks", "orders"], more: [] },
  smm: { main: ["today", "content", "ads", "tasks"], more: [] },
  viewer: { main: ["today", "clients", "money", "tasks"], more: [] },
};
export type V2BarSlot = V2Id | "plus" | "camera" | "more";
/** Нижняя панель телефона (§3.1, §3.2). У владельца «Ещё» и ⚙ уходят в шапку (☰). */
export const BOTTOM_BAR_V2: Record<V2Role, V2BarSlot[]> = {
  owner: ["today", "clients", "plus", "money", "ai"],
  manager: ["today", "clients", "plus", "orders", "more"],
  admin: ["today", "bookings", "clients", "plus", "more"],
  master: ["today", "tasks", "camera", "orders", "more"],
  smm: ["today", "content", "plus", "ads", "more"],
  viewer: ["today", "clients", "tasks", "more"],
};

const shownV2 = (id: V2Id, allowed: NavItemId[], scope: Scope) => allowed.includes(V2_ITEMS[id].needs) && visible(V2_ITEMS[id], scope);

/** Что рисует сайдбар: главные пункты, раскрывающееся «Ещё» (может быть пустым) и всегда «Все разделы». */
export function menuV2(role: V2Role, allowed: NavItemId[], scope: Scope): { main: V2Item[]; more: V2Item[] } {
  const m = MENU_V2[role];
  const pick = (ids: V2Id[]) => ids.filter((id) => shownV2(id, allowed, scope)).map((id) => V2_ITEMS[id]);
  return { main: pick(m.main), more: pick(m.more) };
}
export function barV2(role: V2Role, allowed: NavItemId[], scope: Scope): V2BarSlot[] {
  // Владелец на телефоне: при выбранном бизнесе вместо «ИИ» — главный рабочий раздел этого бизнеса («Записи» у Polar, «Заказы и сделки» у HomeStory). «ИИ» остаётся в «Ещё» и в «Все разделы».
  const base = BOTTOM_BAR_V2[role].map((s): V2BarSlot => (role === "owner" && s === "ai" ? (scope === "polar" ? "bookings" : scope === "homestory" ? "orders" : s) : s));
  return base.filter((s) => (s === "plus" || s === "camera" || s === "more" ? true : shownV2(s, allowed, scope)));
}

export const ALL_SECTIONS_HREF = "/more";
/** Страницы, у которых нет своего пункта в меню и которые открываются из «Все разделы»: подсвечивается он. */
export const ALL_SECTIONS_PATHS = ["/more", "/analytics"];
export const isAllSectionsActive = (path: string) => ALL_SECTIONS_PATHS.some((p) => path === p || path.startsWith(p + "/"));
export const moreLabel = () => tl("common.common.esche");
export const allLabel = () => tl("nav.navConfig.vseRazdely");

/** Подсветка пункта нового меню: свой путь или дочерние пути. «Сегодня» держит и `/decisions`. */
export function isV2Active(it: V2Item, path: string): boolean {
  const on = (base: string) => (base === "/" ? path === "/" : path === base || path.startsWith(base + "/"));
  return on(it.href.split("?")[0]) || it.match.some(on);
}
/** Лежит ли открытая страница под «Ещё» (тогда группа раскрыта). */
export const isInMoreV2 = (more: V2Item[], path: string) => more.some((it) => isV2Active(it, path));

/** Меню «Создать» (+): §4.1. */
export const CREATE_ACTIONS_V2: Action[] = [
  { href: "/content/studio?from=upload", get label() { return tl("nav.navConfig.postIzFoto"); }, icon: "image" },
  { href: "/content/carousel/new", get label() { return tl("content.carBrief.createCarousel"); }, icon: "carousel", flag: "content.plan", action: "content.write", get hint() { return tl("content.carBrief.createCarouselHint"); } },
  { href: "/content/video?mode=montage", get label() { return tl("content.wp4.create.montage"); }, icon: "reel", flag: "content.video", action: "content.write", get hint() { return tl("content.wp4.create.montageHint"); } },
  { href: "/content/video?mode=captions", get label() { return tl("content.wp4.create.captions"); }, icon: "reel", flag: "content.video", action: "content.write", get hint() { return tl("content.wp4.create.captionsHint"); } },
  { href: "/tasks?new=1", get label() { return tl("nav.navConfig.zadacha"); }, icon: "task" },
  { href: "/finance?pay=1", get label() { return tl("nav.navConfig.oplata"); }, icon: "euro" },
  { href: "/inbox/new", get label() { return tl("nav.navConfig.zayavkaZvonok"); }, icon: "chat" },
  { href: "/orders/new", get label() { return tl("nav.navConfig.zakazHomestory"); }, icon: "order", only: "homestory" },
  { href: "/bookings/new", get label() { return tl("nav.navConfig.zapisPolar"); }, icon: "drop", only: "polar" },
  { href: "/finance/invoices/new", get label() { return tl("nav.navConfig.schet"); }, icon: "euro", more: true },
  { href: "/finance/expenses/new", get label() { return tl("common.common.rashod"); }, icon: "euro", get hint() { return tl("nav.navConfig.fotoCheka"); }, more: true },
  { href: "/campaigns/new", get label() { return tl("nav.navConfig.rassylka"); }, icon: "megaphone", more: true },
];

/** «Все разделы» (D3): плоский список, который строится из этих данных и прав. Своих текстов у экрана нет. */
export type AllRow = { href: string; label: string; only?: Biz; /** действие `can()`: строка видна, только если разрешено */ action?: string; /** флаг функции */ flag?: string; needs?: NavItemId };
export type AllSection = { id: string; title: string; needs: NavItemId; only?: Biz; rows: AllRow[] };
export const ALL_SECTIONS: AllSection[] = [
  { id: "today", get title() { return tl("nav.common.segodnya"); }, needs: "today", rows: [{ href: "/", get label() { return tl("nav.common.segodnya"); } }] },
  { id: "clients", get title() { return tl("common.common.klienty"); }, needs: "clients", rows: [
    // lint-copy-allow: название вкладки из словаря 03-spec §3.5
    { href: "/inbox", get label() { return tl("nav.navConfig.zayavkiIPerepiska"); } }, { href: "/crm/leads", get label() { return tl("inbox.leads.title"); } }, { href: "/crm/contacts", get label() { return tl("nav.navConfig.vseKlienty"); } }] },
  { id: "money", get title() { return tl("common.common.dengi"); }, needs: "money", rows: [
    { href: "/finance", get label() { return tl("nav.navConfig.itogMesyaca"); } }, { href: "/finance/report", get label() { return tl("nav.navConfig.otchet"); } }, { href: "/finance/invoices", get label() { return tl("nav.navConfig.scheta"); } },
    { href: "/finance/expenses", get label() { return tl("nav.navConfig.rashody"); } }, { href: "/finance/bank", get label() { return tl("nav.navConfig.bank"); }, action: "finance.read", flag: "money.bank" }, { href: "/analytics", get label() { return tl("nav.navConfig.vseCifry"); }, action: "finance.read" }] },
  { id: "ai", get title() { return tl("common.common.chtoSdelalIi"); }, needs: "ai", rows: [
    { href: "/autopilot", get label() { return tl("common.common.zhurnal"); } }, { href: "/autopilot?tab=auto", get label() { return tl("common.common.bezMoegoDa"); } },
    { href: "/autopilot?tab=lessons", get label() { return tl("nav.navConfig.chemuNauchilsya"); } }, { href: "/autopilot/ai", get label() { return tl("nav.navConfig.rashodIi"); } }] },
  { id: "content", get title() { return tl("common.common.kontent"); }, needs: "content", rows: [
    { href: "/content/plan", get label() { return tl("nav.navConfig.plan"); }, flag: "content.plan" }, { href: "/content/pool", get label() { return tl("nav.navConfig.materialy"); }, flag: "marketing.pool" },
    { href: "/content/library", get label() { return tl("nav.navConfig.biblioteka"); }, flag: "content.library" }, { href: "/content/studio", get label() { return tl("nav.navConfig.studiya"); } },
    { href: "/content/trends", get label() { return tl("nav.navConfig.trendy"); }, flag: "content.trends" }, { href: "/content/queue", get label() { return tl("nav.navConfig.ochered"); }, flag: "content.queue" },
    { href: "/content/video", get label() { return tl("content.wp4.nav.montage"); }, flag: "content.video" }, { href: "/content/seo", label: "SEO", flag: "content.seo" }] },
  { id: "ads", get title() { return tl("common.common.reklama"); }, needs: "ads", rows: [
    { href: "/marketing", get label() { return tl("nav.navConfig.itog"); } }, { href: "/ads", get label() { return tl("nav.navConfig.obyavleniya"); } }, { href: "/lab", get label() { return tl("nav.common.chtoPoprobovat"); }, needs: "lab" },
    { href: "/campaigns", get label() { return tl("nav.navConfig.rassylki"); } }, { href: "/feedback", get label() { return tl("nav.navConfig.otzyvy"); } },
    { href: "/marketing/competitors", get label() { return tl("nav.navConfig.konkurenty"); }, flag: "ads.competitors" }, { href: "/marketing/protect", get label() { return tl("nav.navConfig.zaschitaByudzheta"); }, flag: "ads.protection" },
    { href: "/marketing/ads", get label() { return tl("nav.navConfig.reklamaMeta"); }, action: "ads.read" },
    { href: "/marketing/launch", get label() { return tl("nav.navConfig.zapuskReklamy"); }, action: "ads.propose" },
    { href: "/ads/analysis", get label() { return tl("nav.navConfig.razbor"); }, flag: "ads.analysis" }, { href: "/ads/meta", get label() { return tl("nav.navConfig.kabinetMeta"); }, flag: "ads.meta" },
    { href: "/ads/google", get label() { return tl("nav.navConfig.kabinetGoogle"); }, flag: "ads.google" }, { href: "/ads/money", get label() { return tl("nav.navConfig.dengiReklamy"); }, flag: "ads.funnel" },
    { href: "/ads/funnel", get label() { return tl("nav.navConfig.putDoOplaty"); }, flag: "ads.attribution" }] },
  { id: "tasks", get title() { return tl("common.common.zadachi"); }, needs: "tasks", rows: [{ href: "/tasks", get label() { return tl("common.common.zadachi"); } }] },
  { id: "bookings", get title() { return tl("nav.navConfig.zapisiPolar2"); }, needs: "bookings", only: "polar", rows: [
    { href: "/bookings", get label() { return tl("nav.navConfig.den"); } }, { href: "/bookings/passes", get label() { return tl("nav.navConfig.abonementy"); } }, { href: "/bookings/new", get label() { return tl("nav.navConfig.novayaZapis"); } }] },
  { id: "orders", get title() { return tl("nav.navConfig.zakazyISdelkiHomestory"); }, needs: "orders", only: "homestory", rows: [
    { href: "/orders", get label() { return tl("nav.common.zakazy"); } }, { href: "/crm/deals", get label() { return tl("nav.navConfig.sdelki"); } }, { href: "/orders/day", get label() { return tl("nav.navConfig.vyezdyNaDen"); } }, { href: "/orders/estimates", get label() { return tl("estimates.ui.title"); } }, { href: "/orders/new", get label() { return tl("nav.navConfig.novyyZakaz"); } }] },
];
export function allSections(allowed: NavItemId[], scope: Scope, features: Record<string, boolean> | undefined, canDo: (action: string) => boolean): AllSection[] {
  return ALL_SECTIONS
    .filter((s) => allowed.includes(s.needs) && visible(s, scope))
    .map((s) => ({
      ...s,
      rows: s.rows.filter((r) => (!r.needs || allowed.includes(r.needs)) && (!r.flag || features?.[r.flag] === true) && (!r.action || canDo(r.action)) && visible(r, scope)),
    }))
    .filter((s) => s.rows.length > 0);
}

/** Вкладки разделов нового меню (§3.1): один уровень, ≤5, показываются на страницах-списках. */
export const SECTIONS_V2: Section[] = [
  // lint-copy-allow: название вкладки из словаря 03-spec §3.5
  { id: "clients", get label() { return tl("common.common.klienty"); }, tabs: [{ href: "/inbox", get label() { return tl("nav.navConfig.zayavkiIPerepiska"); } }, { href: "/crm/leads", get label() { return tl("inbox.leads.title"); }, match: ["/crm/leads"] }, { href: "/crm/contacts", get label() { return tl("nav.navConfig.vseKlienty"); }, match: ["/crm/contacts"] }], show: ["/inbox", "/crm/leads", "/crm/contacts"] },
  { id: "money", get label() { return tl("common.common.dengi"); }, tabs: [
    { href: "/finance", get label() { return tl("nav.navConfig.itogMesyaca"); } }, { href: "/finance/report", get label() { return tl("nav.navConfig.otchet"); } },
    { href: "/finance/invoices", get label() { return tl("nav.navConfig.scheta"); }, match: ["/finance/invoices"] }, { href: "/finance/expenses", get label() { return tl("nav.navConfig.rashody"); }, match: ["/finance/expenses"] },
  ], show: ["/finance", "/finance/report", "/finance/invoices", "/finance/expenses"] },
  { id: "ai", get label() { return tl("common.common.chtoSdelalIi"); }, tabs: [
    { href: "/autopilot", get label() { return tl("common.common.zhurnal"); } }, { href: "/autopilot?tab=auto", get label() { return tl("common.common.bezMoegoDa"); } }, { href: "/autopilot?tab=lessons", get label() { return tl("nav.navConfig.chemuNauchilsya"); } }, { href: "/autopilot?tab=limits", get label() { return tl("common.common.limity"); } }, { href: "/autopilot/ai", get label() { return tl("nav.navConfig.rashodIi"); } },
  ], show: ["/autopilot", "/autopilot/ai"] },
  // «Контент» здесь нет: его вкладки (План, Студия с каруселями, Материалы, Библиотека, Видео, Тренды, Очередь…) рисует
  // ContentTabs по CONTENT_TABS с флагами. Урезанная до трёх вкладок строка прятала конструктор каруселей и видео.
  { id: "ads", get label() { return tl("common.common.reklama"); }, tabs: [
    { href: "/marketing", get label() { return tl("nav.navConfig.itog"); } }, { href: "/ads", get label() { return tl("nav.navConfig.obyavleniya"); }, match: ["/ads"] }, { href: "/lab", get label() { return tl("nav.common.chtoPoprobovat"); }, match: ["/lab"] },
    { href: "/campaigns", get label() { return tl("nav.navConfig.rassylki"); }, match: ["/campaigns"] }, { href: "/feedback", get label() { return tl("nav.navConfig.otzyvy"); }, match: ["/feedback"] },
  ], show: ["/marketing", "/ads", "/lab", "/campaigns", "/feedback"] },
  { id: "orders", get label() { return tl("nav.navConfig.zakazyISdelki"); }, only: "homestory", tabs: [{ href: "/orders", get label() { return tl("nav.common.zakazy"); } }, { href: "/crm/deals", get label() { return tl("nav.navConfig.sdelki"); } }, { href: "/orders/day", get label() { return tl("nav.navConfig.vyezdy"); } }, { href: "/orders/estimates", get label() { return tl("estimates.ui.title"); } }], show: ["/orders", "/crm/deals", "/orders/day", "/orders/estimates"] },
  { id: "bookings", get label() { return tl("nav.common.zapisi"); }, only: "polar", tabs: [{ href: "/bookings", get label() { return tl("nav.navConfig.den"); } }, { href: "/bookings/passes", get label() { return tl("nav.navConfig.abonementy"); } }], show: ["/bookings", "/bookings/passes"] },
];
export function sectionForV2(path: string): Section | null {
  const s = SECTIONS_V2.find((x) => x.show.includes(path));
  return s && s.tabs.length > 1 ? s : null;
}

/** Палитра ⌘K: переходы нового меню (названия §3.5). */
export function goActionsV2(allowed: NavItemId[], scope: Scope): Action[] {
  const ids = [...MENU_V2.owner.main, ...MENU_V2.owner.more];
  const pages = ids.filter((id) => shownV2(id, allowed, scope)).map((id): Action => ({ href: V2_ITEMS[id].href, label: V2_ITEMS[id].label, icon: V2_ITEMS[id].icon, only: V2_ITEMS[id].only }));
  return [...pages, { href: ALL_SECTIONS_HREF, label: allLabel(), icon: "menu" }, ...(allowed.includes("settings") ? [{ href: "/settings", label: tl("nav.common.nastroyki"), icon: "gear" }] : [])];
}
