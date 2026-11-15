/** Единый список разделов и быстрых действий: сайдбар, /more, меню «Создать» и палитра берут его отсюда. */
export type Scope = "all" | "polar" | "homestory";
export type Counts = { inbox: number; tasks: number; overdue: number; approvals: number; orders: number; outbox: number };
export type Biz = "polar" | "homestory";

export type NavItem = { href: string; label: string; icon: string; badge?: keyof Counts; only?: Biz; /** вкладка /tasks?tab=… */ tab?: string };

export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "Сегодня", items: [
    { href: "/", label: "Обзор", icon: "overview" },
    { href: "/inbox", label: "Инбокс", icon: "chat", badge: "inbox" },
    { href: "/tasks", label: "Задачи", icon: "task", badge: "overdue" },
    { href: "/tasks?tab=outbox", label: "К отправке", icon: "send", badge: "outbox", tab: "outbox" },
  ] },
  { title: "Клиенты", items: [
    { href: "/crm/contacts", label: "Клиенты", icon: "users" },
    { href: "/crm/deals", label: "Сделки", icon: "deal" },
    { href: "/orders", label: "Заказы", icon: "order", badge: "orders", only: "homestory" },
    { href: "/bookings", label: "Записи", icon: "drop", only: "polar" },
  ] },
  { title: "Деньги", items: [
    { href: "/finance", label: "Финансы", icon: "euro" },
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

export const SETTINGS_ITEMS: NavItem[] = [
  { href: "/settings", label: "Общие и интеграции", icon: "gear" },
  { href: "/settings#rules", label: "Автозадачи", icon: "check" },
  { href: "/settings/team", label: "Команда", icon: "users" },
  { href: "/settings/catalog", label: "Каталог и цены", icon: "order", only: "homestory" },
  { href: "/settings/schedule", label: "Расписание Polar", icon: "calendar", only: "polar" },
  { href: "/settings/company", label: "Реквизиты", icon: "note" },
  { href: "/settings/data", label: "Данные: импорт и экспорт", icon: "inbox" },
];

export const visible = (it: { only?: Biz }, scope: Scope) => !it.only || scope === "all" || scope === it.only;

/** Что создаём. Ссылки — контракт URL с пакетами A/B/C. */
export type Action = { href: string; label: string; icon: string; only?: Biz; hint?: string; /** второй уровень меню «Создать» (раздел «Ещё») */ more?: boolean };
export const CREATE_ACTIONS: Action[] = [
  { href: "/inbox/new", label: "Звонок или сообщение", icon: "chat", hint: "Инбокс" },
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
  { href: "/inbox", label: "Инбокс", icon: "chat" },
  { href: "/tasks", label: "Мои задачи", icon: "task" },
  { href: "/tasks?tab=outbox", label: "К отправке", icon: "send" },
  { href: "/crm/deals", label: "Сделки", icon: "deal" },
  { href: "/orders", label: "Заказы HomeStory", icon: "order", only: "homestory" },
  { href: "/bookings", label: "Записи Polar", icon: "drop", only: "polar" },
  { href: "/finance", label: "Финансы", icon: "euro" },
  { href: "/content/approvals", label: "Контент на согласовании", icon: "image" },
  { href: "/settings", label: "Настройки", icon: "gear" },
];
