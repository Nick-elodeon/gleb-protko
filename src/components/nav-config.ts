/** Единый список разделов и быстрых действий: сайдбар, /more, меню «Создать» и палитра берут его отсюда. */
/** Клиентский файл: типы id и ключей панели дублируют `lib/nav-role.ts` (тот тянет серверный `can()`). */
export type NavItemId = "today" | "decisions" | "inbox" | "tasks" | "clients" | "orders" | "bookings" | "money" | "marketing" | "lab" | "autopilot" | "settings";
export type BarKey = "owner" | "admin" | "manager" | "master" | "smm" | "viewer";
import type { SectionTab } from "./ui/section-tabs";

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
  { title: "Каждый день", items: [
    { id: "today", href: "/", label: "Сегодня", icon: "sun" },
    { id: "decisions", href: "/decisions", label: "Решения", icon: "decide", badge: "decisions", match: ["/decisions"] },
    { id: "inbox", href: "/inbox", label: "Переписка", icon: "chat", badge: "inbox" },
    { id: "tasks", href: "/tasks", label: "Задачи", icon: "task", badge: "overdue" },
  ] },
  { title: "Клиенты и деньги", items: [
    { id: "clients", href: "/crm/contacts", label: "Клиенты", icon: "users", match: ["/crm"] },
    { id: "orders", href: "/orders", label: "Заказы", icon: "order", badge: "orders", only: "homestory" },
    { id: "bookings", href: "/bookings", label: "Записи", icon: "drop", only: "polar" },
    { id: "money", href: "/finance", label: "Деньги", icon: "euro" },
    { id: "marketing", href: "/marketing", label: "Маркетинг", icon: "megaphone", badge: "approvals", match: ["/marketing", "/content", "/campaigns", "/ads", "/feedback"] },
    { id: "lab", href: "/lab", label: "Лаборатория", icon: "flask" },
  ] },
  { title: "Система", items: [
    { id: "autopilot", href: "/autopilot", label: "Автопилот", icon: "autopilot" },
  ] },
];
export const SETTINGS_NAV: NavItem & { id: NavItemId } = { id: "settings", href: "/settings", label: "Настройки", icon: "gear" };

/** Пути карточек: на телефоне нижняя навигация там скрыта (SPEC §1.3). Списки и формы создания — не карточки. */
const NOT_CARD = new Set(["new", "day", "passes", "print", "studio", "calendar", "approvals", "posts"]);
export function isCardPath(path: string): boolean {
  const m = /^\/(orders|crm\/contacts|crm\/deals|tasks|inbox|lab|campaigns|content\/posts|bookings)\/([^/]+)/.exec(path);
  return !!m && !NOT_CARD.has(m[2]);
}

/** Вкладки разделов поверх существующих URL (0B.5). Панель рисуется, только если путь — одна из страниц `show`. */
export type Section = { id: string; label: string; tabs: SectionTab[]; show: string[]; /** Страницы с этим префиксом тоже показывают панель (M0-3: `/marketing/**`, `/ads/**`). */ showPrefix?: string[]; only?: Biz };
export const SECTIONS: Section[] = [
  { id: "clients", label: "Клиенты", tabs: [{ href: "/crm/contacts", label: "Люди" }, { href: "/crm/deals", label: "Сделки" }], show: ["/crm/contacts", "/crm/deals"] },
  { id: "orders", label: "Заказы", only: "homestory", tabs: [{ href: "/orders", label: "Доска" }, { href: "/orders/day", label: "Выезды" }], show: ["/orders", "/orders/day"] },
  { id: "bookings", label: "Записи", only: "polar", tabs: [{ href: "/bookings", label: "День" }, { href: "/bookings/passes", label: "Абонементы" }], show: ["/bookings", "/bookings/passes"] },
  { id: "money", label: "Деньги", tabs: [{ href: "/finance", label: "Платежи" }, { href: "/finance/invoices", label: "Счета", match: ["/finance/invoices"] }, { href: "/finance/expenses", label: "Расходы", match: ["/finance/expenses"] }, { href: "/finance/bank", label: "Банк", match: ["/finance/bank"] },
    // wave 6B
    { href: "/finance/report", label: "Отчёт", match: ["/finance/report"] }, { href: "/finance/close", label: "Закрытие месяца", match: ["/finance/close"] }], show: ["/finance", "/finance/invoices", "/finance/expenses", "/finance/bank", "/finance/report", "/finance/close"] },
  { id: "marketing", label: "Маркетинг", tabs: [
    // M0-3 (12-ux-screens §1.1): Обзор · Контент · Реклама · Ассистент · Конкуренты · Защита · Рассылки · Отзывы. Новые экраны — за флагами.
    { href: "/marketing", label: "Обзор", match: ["/marketing"] },
    { href: "/content", label: "Контент", match: ["/content"] },
    { href: "/ads", label: "Реклама", match: ["/ads"] },
    { href: "/marketing/assistant", label: "Ассистент", flag: "marketing.assistant" },
    { href: "/marketing/competitors", label: "Конкуренты", flag: "ads.competitors" },
    { href: "/marketing/protect", label: "Защита", flag: "ads.protection" },
    { href: "/campaigns", label: "Рассылки", match: ["/campaigns"] },
    { href: "/feedback", label: "Отзывы", match: ["/feedback"] },
  ], show: ["/content", "/content/calendar", "/content/approvals", "/content/posts", "/campaigns", "/ads", "/feedback", "/marketing"], showPrefix: ["/marketing/", "/ads/"] },
];
export function sectionFor(path: string): Section | null {
  const s = SECTIONS.find((x) => x.show.includes(path) || x.showPrefix?.some((p) => path.startsWith(p)));
  return s && s.tabs.length > 1 ? s : null; // одна вкладка — не вкладки
}

export const SETTINGS_ITEMS: NavItem[] = [
  { href: "/settings/profile", label: "Профиль и Telegram", icon: "users" },
  { href: "/settings", label: "Общие и интеграции", icon: "gear" },
  { href: "/settings#rules", label: "Автозадачи", icon: "check" },
  { href: "/settings/templates", label: "Шаблоны задач", icon: "check" },
  { href: "/settings/team", label: "Люди", icon: "users" },
  { href: "/settings/integrations", label: "Соцсети и публикации", icon: "chat" },
  { href: "/settings/catalog", label: "Каталог и цены", icon: "order", only: "homestory" },
  { href: "/settings/schedule", label: "Расписание Polar", icon: "calendar", only: "polar" },
  { href: "/settings/company", label: "Реквизиты", icon: "note" },
  { href: "/settings/data", label: "Данные: импорт и экспорт", icon: "inbox" },
];

export const visible = (it: { only?: Biz }, scope: Scope) => !it.only || scope === "all" || scope === it.only;

/** Что создаём. Ссылки — контракт URL с пакетами A/B/C. */
export type Action = { href: string; label: string; icon: string; only?: Biz; hint?: string; /** второй уровень меню «Создать» (раздел «Ещё») */ more?: boolean };
export const CREATE_ACTIONS: Action[] = [
  { href: "/inbox/new", label: "Звонок или сообщение", icon: "chat", hint: "Переписка" },
  { href: "/finance?pay=1", label: "Оплата", icon: "euro" },
  { href: "/tasks?new=1", label: "Задача", icon: "task" },
  { href: "/crm/contacts?new=1", label: "Клиент", icon: "users" },
  { href: "/crm/deals?new=1", label: "Сделка", icon: "deal" },
  { href: "/orders/new", label: "Заказ HomeStory", icon: "order", only: "homestory" },
  { href: "/bookings/new", label: "Запись Polar", icon: "drop", only: "polar" },
  { href: "/content/studio?new=1", label: "Пост или сторис", icon: "image", more: true },
  { href: "/campaigns/new", label: "Рассылка", icon: "megaphone", more: true },
];

export const GO_ACTIONS: Action[] = [
  { href: "/", label: "Сегодня", icon: "sun" },
  { href: "/decisions", label: "Решения", icon: "decide" },
  { href: "/inbox", label: "Переписка", icon: "chat" },
  { href: "/tasks", label: "Мои задачи", icon: "task" },
  { href: "/decisions?kind=outbox", label: "К отправке", icon: "send" },
  { href: "/crm/deals", label: "Сделки", icon: "deal" },
  { href: "/orders", label: "Заказы HomeStory", icon: "order", only: "homestory" },
  { href: "/bookings", label: "Записи Polar", icon: "drop", only: "polar" },
  { href: "/finance", label: "Деньги", icon: "euro" },
  { href: "/analytics", label: "Все цифры", icon: "chart" },
  { href: "/autopilot", label: "Автопилот", icon: "autopilot" },
  { href: "/content/approvals", label: "Контент на согласовании", icon: "image" },
  { href: "/settings", label: "Настройки", icon: "gear" },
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
export type FlaggedTab = { href: string; label: string; flag?: string; match?: string[] };
/** Tabs of «Маркетинг → Контент» (SOCIAL-ASSIST-PORT §4.8). Existing URLs first, in the agreed order. */
export const CONTENT_TABS: FlaggedTab[] = [
  { href: "/content/calendar", label: "Календарь" },
  { href: "/content/plan", label: "План", flag: "content.plan" },
  { href: "/content/studio", label: "Студия" },
  { href: "/content/pool", label: "Материалы", flag: "marketing.pool" },
  { href: "/content/library", label: "Библиотека", flag: "content.library" },
  { href: "/content/knowledge", label: "Знания", flag: "content.knowledge" },
  { href: "/content/trends", label: "Тренды", flag: "content.trends" },
  { href: "/content/video", label: "Видео", flag: "content.video" },
  { href: "/content/queue", label: "Очередь", flag: "content.queue" },
  { href: "/content/seo", label: "SEO", flag: "content.seo" },
  { href: "/content/approvals", label: "Согласования" },
];
/** Tabs of «Маркетинг → Реклама» (package F builds the pages; `/ads` exists). */
export const ADS_TABS: FlaggedTab[] = [
  { href: "/ads", label: "Обзор" },
  { href: "/ads/ads", label: "Объявления", flag: "ads.analysis" },
  { href: "/ads/analysis", label: "Анализ", flag: "ads.analysis" },
  { href: "/ads/history", label: "История", flag: "ads.analysis" },
  // M0-3: кабинеты (экраны за флагами, по умолчанию выключены); вторая строка «Meta · Google · Анализ · История» (12-ux-screens §1.1)
  { href: "/ads/meta", label: "Meta", flag: "ads.meta" },
  { href: "/ads/google", label: "Google", flag: "ads.google" },
  // M1-8: «Деньги маркетинга» (месяц в деньгах, НДС, темп, источники)
  { href: "/ads/money", label: "Деньги", flag: "ads.funnel" },
  // M6: «Сквозная воронка» (цена каждого шага, «Без привязки», три числа, сверка)
  { href: "/ads/funnel", label: "Воронка", flag: "ads.attribution" },
];
export const visibleTabs = (tabs: FlaggedTab[], features: Record<string, boolean> | undefined): FlaggedTab[] =>
  tabs.filter((t) => !t.flag || features?.[t.flag] === true);
