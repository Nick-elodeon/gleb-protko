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

// ============================================================================ ui.owner_v2 (SPEC §3.1, §3.2, §3.5)
// Новое меню живёт рядом со старым: флаг выключен — всё выше работает как раньше. Файл клиентский: без серверного `can()`,
// права приходят готовыми (`allowed` из `lib/nav-role.ts`, а для строк «Все разделов» — функция `canDo`).

export type V2Id = "today" | "clients" | "money" | "ai" | "content" | "ads" | "tasks" | "bookings" | "orders";
export type V2Item = {
  id: V2Id; href: string; label: string; icon: string; badge?: BadgeKey; only?: Biz; hint?: string;
  /** Пути, на которых пункт подсвечен (по префиксу), кроме собственного href. */
  match: string[];
  /** Ключ прав из `can("nav.*")`. Новые ключи `nav.ai/content/ads` заводит П9; пока их роль играют старые (запрос в 05-requests). */
  needs: NavItemId;
};

/** Названия — §3.5. */
export const V2_ITEMS: Record<V2Id, V2Item> = {
  today: { id: "today", href: "/", label: "Сегодня", icon: "sun", badge: "decisions", match: ["/decisions"], needs: "today", hint: "Что ждёт вашего решения" },
  clients: { id: "clients", href: "/inbox", label: "Клиенты", icon: "users", badge: "inbox", match: ["/inbox", "/crm/contacts"], needs: "clients", hint: "Заявки, переписка, все клиенты" },
  money: { id: "money", href: "/finance/report", label: "Деньги", icon: "euro", match: ["/finance", "/analytics"], needs: "money", hint: "Итог месяца, платежи, счета" },
  ai: { id: "ai", href: "/autopilot", label: "Что сделал ИИ", icon: "autopilot", match: ["/autopilot"], needs: "autopilot", hint: "Журнал и что доверено ИИ" },
  content: { id: "content", href: "/content/plan", label: "Контент", icon: "image", match: ["/content"], needs: "marketing", hint: "План, материалы, опубликовано" },
  ads: { id: "ads", href: "/marketing", label: "Реклама", icon: "megaphone", badge: "approvals", match: ["/marketing", "/ads", "/campaigns", "/feedback", "/lab"], needs: "marketing", hint: "Итог, объявления, рассылки" },
  tasks: { id: "tasks", href: "/tasks", label: "Задачи", icon: "task", badge: "overdue", match: [], needs: "tasks", hint: "Мои, команда, просрочено" },
  bookings: { id: "bookings", href: "/bookings", label: "Записи · Polar", icon: "drop", only: "polar", match: [], needs: "bookings", hint: "День и абонементы" },
  orders: { id: "orders", href: "/orders", label: "Заказы и сделки · HomeStory", icon: "order", badge: "orders", only: "homestory", match: ["/crm/deals"], needs: "orders", hint: "Заказы, сделки, КП" },
};
/** Короткие подписи нижней панели (длинные не влезают в 1/5 экрана). */
export const V2_BAR_LABEL: Partial<Record<V2Id, string>> = { bookings: "Записи", orders: "Заказы", ai: "ИИ" };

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
  return BOTTOM_BAR_V2[role].filter((s) => (s === "plus" || s === "camera" || s === "more" ? true : shownV2(s, allowed, scope)));
}

export const ALL_SECTIONS_HREF = "/more";
export const MORE_LABEL = "Ещё";
export const ALL_LABEL = "Все разделы";

/** Подсветка пункта нового меню: свой путь или дочерние пути. «Сегодня» держит и `/decisions`. */
export function isV2Active(it: V2Item, path: string): boolean {
  const on = (base: string) => (base === "/" ? path === "/" : path === base || path.startsWith(base + "/"));
  return on(it.href.split("?")[0]) || it.match.some(on);
}
/** Лежит ли открытая страница под «Ещё» (тогда группа раскрыта). */
export const isInMoreV2 = (more: V2Item[], path: string) => more.some((it) => isV2Active(it, path));

/** Меню «Создать» (+): §4.1. */
export const CREATE_ACTIONS_V2: Action[] = [
  { href: "/content/studio?from=upload", label: "Пост из фото", icon: "image" },
  { href: "/tasks?new=1", label: "Задача", icon: "task" },
  { href: "/finance?pay=1", label: "Оплата", icon: "euro" },
  { href: "/inbox/new", label: "Заявка или звонок", icon: "chat" },
  { href: "/orders/new", label: "Заказ HomeStory", icon: "order", only: "homestory" },
  { href: "/bookings/new", label: "Запись Polar", icon: "drop", only: "polar" },
  { href: "/finance/invoices/new", label: "Счёт", icon: "euro", more: true },
  { href: "/finance/expenses/new", label: "Расход (фото чека)", icon: "euro", more: true },
  { href: "/campaigns/new", label: "Рассылка", icon: "megaphone", more: true },
];

/** «Все разделы» (D3): плоский список, который строится из этих данных и прав. Своих текстов у экрана нет. */
export type AllRow = { href: string; label: string; only?: Biz; /** действие `can()`: строка видна, только если разрешено */ action?: string; /** флаг функции */ flag?: string; needs?: NavItemId };
export type AllSection = { id: string; title: string; needs: NavItemId; only?: Biz; rows: AllRow[] };
export const ALL_SECTIONS: AllSection[] = [
  { id: "today", title: "Сегодня", needs: "today", rows: [{ href: "/", label: "Сегодня" }] },
  { id: "clients", title: "Клиенты", needs: "clients", rows: [
    { href: "/inbox", label: "Заявки и переписка" }, { href: "/crm/contacts", label: "Все клиенты" }] },
  { id: "money", title: "Деньги", needs: "money", rows: [
    { href: "/finance/report", label: "Итог месяца" }, { href: "/finance", label: "Платежи и долги" }, { href: "/finance/invoices", label: "Счета" },
    { href: "/finance/expenses", label: "Расходы" }, { href: "/finance/bank", label: "Банк", action: "finance.read", flag: "money.bank" }, { href: "/analytics", label: "Все цифры", action: "finance.read" }] },
  { id: "ai", title: "Что сделал ИИ", needs: "autopilot", rows: [
    { href: "/autopilot", label: "Журнал" }, { href: "/autopilot?tab=limits", label: "Без моего «Да»" },
    { href: "/autopilot?tab=lessons", label: "Чему научился" }, { href: "/autopilot/ai", label: "Расход ИИ" }] },
  { id: "content", title: "Контент", needs: "marketing", rows: [
    { href: "/content/plan", label: "План", flag: "content.plan" }, { href: "/content/pool", label: "Материалы", flag: "marketing.pool" },
    { href: "/content/library", label: "Опубликовано", flag: "content.library" }, { href: "/content/studio", label: "Студия" },
    { href: "/content/trends", label: "Тренды", flag: "content.trends" }, { href: "/content/queue", label: "Очередь публикаций", flag: "content.queue" },
    { href: "/content/video", label: "Видео", flag: "content.video" }, { href: "/content/seo", label: "SEO", flag: "content.seo" }] },
  { id: "ads", title: "Реклама", needs: "marketing", rows: [
    { href: "/marketing", label: "Итог" }, { href: "/ads", label: "Объявления" }, { href: "/lab", label: "Что попробовать", needs: "lab" },
    { href: "/campaigns", label: "Рассылки" }, { href: "/feedback", label: "Отзывы" },
    { href: "/marketing/competitors", label: "Конкуренты", flag: "ads.competitors" }, { href: "/marketing/protect", label: "Защита бюджета", flag: "ads.protection" },
    { href: "/ads/analysis", label: "Разбор объявлений", flag: "ads.analysis" }, { href: "/ads/meta", label: "Кабинет Meta", flag: "ads.meta" },
    { href: "/ads/google", label: "Кабинет Google", flag: "ads.google" }, { href: "/ads/money", label: "Деньги рекламы", flag: "ads.funnel" },
    { href: "/ads/funnel", label: "Путь до оплаты", flag: "ads.attribution" }] },
  { id: "tasks", title: "Задачи", needs: "tasks", rows: [{ href: "/tasks", label: "Задачи" }] },
  { id: "bookings", title: "Записи · Polar", needs: "bookings", only: "polar", rows: [
    { href: "/bookings", label: "День" }, { href: "/bookings/passes", label: "Абонементы" }, { href: "/bookings/new", label: "Новая запись" }] },
  { id: "orders", title: "Заказы и сделки · HomeStory", needs: "orders", only: "homestory", rows: [
    { href: "/orders", label: "Заказы" }, { href: "/crm/deals", label: "Сделки" }, { href: "/orders/day", label: "Выезды на день" }, { href: "/orders/new", label: "Новый заказ" }] },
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
  { id: "clients", label: "Клиенты", tabs: [{ href: "/inbox", label: "Заявки и переписка" }, { href: "/crm/contacts", label: "Все клиенты", match: ["/crm/contacts"] }], show: ["/inbox", "/crm/contacts"] },
  { id: "money", label: "Деньги", tabs: [
    { href: "/finance/report", label: "Итог месяца" }, { href: "/finance", label: "Платежи и долги" },
    { href: "/finance/invoices", label: "Счета", match: ["/finance/invoices"] }, { href: "/finance/expenses", label: "Расходы", match: ["/finance/expenses"] },
  ], show: ["/finance", "/finance/report", "/finance/invoices", "/finance/expenses"] },
  { id: "ai", label: "Что сделал ИИ", tabs: [
    { href: "/autopilot", label: "Журнал" }, { href: "/autopilot?tab=limits", label: "Без моего «Да»" }, { href: "/autopilot?tab=lessons", label: "Чему научился" }, { href: "/autopilot/ai", label: "Расход ИИ" },
  ], show: ["/autopilot", "/autopilot/ai"] },
  { id: "content", label: "Контент", tabs: [
    { href: "/content/plan", label: "План", match: ["/content/plan"] }, { href: "/content/pool", label: "Материалы", match: ["/content/pool"] }, { href: "/content/library", label: "Опубликовано", match: ["/content/library"] },
  ], show: ["/content/plan", "/content/pool", "/content/library"] },
  { id: "ads", label: "Реклама", tabs: [
    { href: "/marketing", label: "Итог" }, { href: "/ads", label: "Объявления", match: ["/ads"] }, { href: "/lab", label: "Что попробовать", match: ["/lab"] },
    { href: "/campaigns", label: "Рассылки", match: ["/campaigns"] }, { href: "/feedback", label: "Отзывы", match: ["/feedback"] },
  ], show: ["/marketing", "/ads", "/lab", "/campaigns", "/feedback"] },
  { id: "orders", label: "Заказы и сделки", only: "homestory", tabs: [{ href: "/orders", label: "Заказы" }, { href: "/crm/deals", label: "Сделки" }, { href: "/orders/day", label: "Выезды" }], show: ["/orders", "/crm/deals", "/orders/day"] },
  { id: "bookings", label: "Записи", only: "polar", tabs: [{ href: "/bookings", label: "День" }, { href: "/bookings/passes", label: "Абонементы" }], show: ["/bookings", "/bookings/passes"] },
];
export function sectionForV2(path: string): Section | null {
  const s = SECTIONS_V2.find((x) => x.show.includes(path));
  return s && s.tabs.length > 1 ? s : null;
}

/** Палитра ⌘K: переходы нового меню (названия §3.5). */
export function goActionsV2(allowed: NavItemId[], scope: Scope): Action[] {
  const ids = [...MENU_V2.owner.main, ...MENU_V2.owner.more];
  const pages = ids.filter((id) => shownV2(id, allowed, scope)).map((id): Action => ({ href: V2_ITEMS[id].href, label: V2_ITEMS[id].label, icon: V2_ITEMS[id].icon, only: V2_ITEMS[id].only }));
  return [...pages, { href: ALL_SECTIONS_HREF, label: ALL_LABEL, icon: "menu" }, ...(allowed.includes("settings") ? [{ href: "/settings", label: "Настройки", icon: "gear" }] : [])];
}
