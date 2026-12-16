/**
 * Fallback values for every setting (see critique.md, section 3). The database only stores overrides;
 * without a row getSetting() returns the value from here. Keep this the single place for such constants.
 */
export type QuoteTexts = { greeting: string; terms: string };
export type PolarResource = { key: string; name: string; capacity: number };
export type PolarService = { key: string; name: string; resourceKey: string; durationMin: number; price: number | null };
export type PassType = { key: string; title: string; sessions: number; validDays: number; price: number | null };
export type DayHours = [from: string, to: string] | null;
export type RuleKey = "new_lead" | "measure_reminder" | "quote_followup" | "no_show" | "debt";
export type RuleCfg = { enabled: boolean; /** minutes; negative = before the event */ offsetMin: number; text: string };

export type ExpenseCategory = { key: string; label: string };
export type MoneySeller = { name: string; regNo: string; vatNo: string; address: string; phone: string; email: string; iban: string; bank: string };
export type DataRetentionCfg = {
  /** The daily worker builds the «что было бы удалено» report (never deletes). */
  enabled: boolean;
  /** Conversations of a client without orders, payments or visits: months after the last message. */
  conversationsMonths: number;
  /** Health questionnaire details: months after the last visit (the consent text says 12). */
  waiversMonths: number;
  /** Inactive leads (no orders, payments, visits): months after the last activity. */
  leadsMonths: number;
  /** Art. 12(3): days to answer a request. */
  requestDays: number;
  /** A task this many days before the term. */
  reminderDays: number;
};

export type SettingsMap = {
  // ---- wave 5C «Деньги-минимум» (one SIA for both businesses, Q11 default; everything is changed in /finance/settings)
  /** VAT of invoices: `included` = prices already contain VAT (as in the catalog and quotes), `excluded` = added on top, `off` = not a payer. */
  "money.vat": { mode: "included" | "excluded" | "off"; rate: number };
  /** Seller details printed on invoices. Empty name → the details of «Реквизиты» (homestory.company) are used. */
  "money.seller": MoneySeller;
  /** Series prefixes by business (Q11: PR- and HS-), default payment term in days, footer text of the PDF. */
  "money.invoice": { seriesPolar: string; seriesHomestory: string; dueDays: number; footer: string };
  "money.expenseCategories": ExpenseCategory[];
  /**
   * W2 (П4): is the VAT on ad platform bills (Meta, Google) returned to the business? `false` (default, until the accountant answers Q2): the VAT is
   * a cost, profit carries cabinet spend + VAT and is marked «≈, допущение». `true`: ads count without VAT.
   */
  "finance.ads_vat_refundable": boolean;
  /**
   * W3 (Q1): цвета брендов в панели. `current` (по умолчанию) = как сейчас: Polar синий, HomeStory зелёный. `proposal` = предложение:
   * Polar синий `#1E6FD9`, HomeStory «орех» `#6E5A4B` (зелёный путался со статусом «хорошо»). Решения Глеба ещё нет: ничего не меняем сами.
   */
  "brand.palette": "current" | "proposal";
  /** W3 (Telegram, D11): до какой суммы (в центах) деньги можно решить в чате с PIN. Выше — только в панели. По умолчанию 300 €. */
  "telegram.money_limit_cents": number;
  /** Чей старый единый Instagram-ключ (`ig_account` или env): `polar`, `homestory` или пусто = не известно (тогда ключ не засчитывается ни одному бизнесу). */
  "content.ig_legacy_business": "" | "polar" | "homestory";
  /** Payment link provider key (`manual` = none; the owner chooses a provider later, DEFERRED). No keys are stored here. */
  "money.paymentProvider": string;
  "homestory.prepayPercent": number;
  "homestory.quoteValidDays": number;
  "homestory.quoteLinkGraceDays": number;
  "homestory.vat": { mode: "included" | "excluded" | "off"; rate: number; showLine: boolean };
  "homestory.discountPresets": { label: string; percent: number }[];
  "homestory.quoteTexts": Record<"ru" | "lv" | "en", QuoteTexts>;
  "homestory.reviewUrl": string;
  /** Link to the Google review form of Polar (4B: shown to every client after the rating). */
  "polar.reviewUrl": string;
  "homestory.company": {
    name: string; regNo: string; vatNo: string; address: string; phone: string; email: string;
    iban: string; bank: string; showBank: boolean;
  };
  /** Curtain fabric helper: metres = width * foldFactor * (1 + reservePercent/100), rounded up to roundStep. */
  "homestory.calc": { foldFactor: number; reservePercent: number; roundStep: number };
  /** Last number of the "D-<seq>" sequence for deal quotes. */
  "homestory.dealSeq": number;
  "polar.resources": PolarResource[];
  "polar.hours": Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", DayHours>;
  /** false until the owner confirms the hours (the UI shows a "check this" banner). */
  "polar.hoursConfirmed": boolean;
  "polar.services": PolarService[];
  "polar.passTypes": PassType[];
  "polar.noShowPolicy": { createTask: boolean; prepayRequired: boolean };
  /** Altegio stays connected in parallel; manual bookings carry origin = 'manual'. */
  "polar.altegioParallel": boolean;
  /** 0029: who sends the automatic messages to Polar clients (reminders, confirmations, reviews, win-back): `altegio` while it is connected, `panel` from the move day. */
  "polar.clientMessagesBy": "altegio" | "panel";
  /** Local-time window in which messages/tasks are due (Riga). */
  sendingWindow: { fromHour: number; toHour: number };
  rules: Record<RuleKey, RuleCfg>;
  /** Wave 5 (package E): retention rules (months) and request terms. The defaults are PROPOSALS: the worker only reports, the owner approves. */
  "data.retention": DataRetentionCfg;
  /** Wave 5 (package D): content rubrics of a business (read with the business argument); empty = defaults of `content/d/pure`. */
  "content.pillars": import("./content/d/pure").Rubric[];
  /** Threads rhythm of a business (read with the business argument); empty = the 5-slot default of `content/threads-rules`. */
  "content.threads_week": import("./content/threads-rules").ThreadsSlot[];
  /** Wave 5 (package D): result of the last refresh per trend source (honest empty states). */
  "content.trend_sources": Record<string, { at: string; state: "on" | "off" | "error"; reason?: string; items: number }>;
  /** SA5: YouTube niche queries of a business (read with the business argument); empty = the niche words of the brand. */
  "content.trend_prefs": { youtubeQueries: string[] };
  /** SA5: topic plan of the SEO calendar of a business (read with the business argument): topics with date and status. */
  "seo.calendar": { topics: import("./search/calendar-pure").SeoTopic[]; updatedAt: string | null };
  /**
   * M0-1 (MARKETING-PLAN A.0-1): pool materials and AI, read with the business argument (null = «Общее»). `describePeopleless`:
   * the AI may describe a material whose `people_state = none` was confirmed by a person or the local detector. Off by default;
   * photos with people / unchecked ones never go to a model (only an explicit per-material `ai_allowed` of the owner).
   */
  "pool.ai": { describePeopleless: boolean };
  /** Claude montage of the business (per business): style guide, animations the owner approved (few-shot), rules from his corrections. */
  "video.claudeStyle": { guide: string; examples: { name: string; code: string; props?: Record<string, unknown>; approvedAt?: string }[]; learnedRules: string[] };
  /** M1-6 (A.1.3): the bot of materials. `defaultBusiness`: ask every time (buttons) | a business; `peopleDefault`: what «Люди» is when nobody answers. */
  "pool.bot": { defaultBusiness: "ask" | "polar" | "homestory"; peopleDefault: "unknown" };
  /**
   * Telegram groups / channels / forum topics where the whole team drops materials (owner, 01.12). `business` null: the bot asks
   * under every batch (buttons Polar / HomeStory) unless the caption has #polar / #homestory. `thread`: one topic of a forum group.
   */
  "pool.groups": { chats: Array<{ chatId: string; thread: number | null; title: string; business: "polar" | "homestory" | null; addedBy: string | null; at: string }> };
  /**
   * M6 (MARKETING-PLAN G, `08`, `11` §4.3): attribution and conversion return. `conversionsPaused` — the emergency switch «пауза всех исходящих
   * конверсий» (deliveries wait, nothing is lost); lookbacks of the last paid touch; `leadHoldMinutes` — anti-spam hold of a lead before CAPI /
   * Data Manager (`13` P1-19); `callNumbers` — static numbers per source (owner's decision); retention in days / months (`11` §9.2 п.5).
   */
  tracking: {
    conversionsPaused: boolean; pausedBy: string | null; pausedAt: string | null;
    lookbackPolar: number; lookbackHomestory: number; leadHoldMinutes: number;
    callNumbers: { label: string; source: string; business: "polar" | "homestory" }[];
    retention: { ipDays: number; touchMonths: number; conversionMonths: number; callMonths: number };
  };
  /** 0059 «Переезд из Битрикса»: даты плана (YYYY-MM-DD), правит владелец на странице «Переезд». */
  "migration.plan": MigrationPlan;
  /** Чек-лист дня WhatsApp: кто и когда отметил пункт. */
  "migration.checklist": { done: Record<string, { by: string | null; byName: string | null; at: string }> };
};

/** Даты плана переезда: старт (первая выгрузка), день WhatsApp, финальная выгрузка, выключение Битрикса. Пустая строка — не назначено (владелец ставит сам). */
export type MigrationPlan = { startDay: string; whatsappDay: string; finalDay: string; offDay: string };

export type SettingKey = keyof SettingsMap;

const allDays = (from: string, to: string): [string, string] => [from, to];

export const SETTINGS_DEFAULTS: SettingsMap = {
  "money.vat": { mode: "included", rate: 21 },
  "money.seller": { name: "", regNo: "", vatNo: "", address: "", phone: "", email: "", iban: "", bank: "" },
  "money.invoice": { seriesPolar: "PR", seriesHomestory: "HS", dueDays: 7, footer: "" },
  "money.expenseCategories": [
    { key: "materials", label: "Материалы и ткани" }, { key: "equipment", label: "Оборудование и инструменты" },
    { key: "rent", label: "Аренда" }, { key: "utilities", label: "Коммунальные и связь" },
    { key: "marketing", label: "Реклама и маркетинг" }, { key: "transport", label: "Транспорт и доставка" },
    { key: "services", label: "Услуги подрядчиков" }, { key: "software", label: "Программы и подписки" },
    { key: "taxes", label: "Налоги и сборы" }, { key: "other", label: "Прочее" },
  ],
  "money.paymentProvider": "manual",
  "finance.ads_vat_refundable": false,
  "brand.palette": "current",
  "telegram.money_limit_cents": 30000,
  "content.ig_legacy_business": "",
  "data.retention": { enabled: true, conversationsMonths: 36, waiversMonths: 12, leadsMonths: 24, requestDays: 30, reminderDays: 5 },
  "homestory.prepayPercent": 50,
  "homestory.quoteValidDays": 14,
  "homestory.quoteLinkGraceDays": 30,
  "homestory.vat": { mode: "included", rate: 21, showLine: true },
  "homestory.discountPresets": [
    { label: "Повторный заказ", percent: 10 },
    { label: "Химчистка + пошив", percent: 10 },
    { label: "День рождения", percent: 18 },
  ],
  "homestory.quoteTexts": {
    ru: { greeting: "Здравствуйте, {имя}! Отправляем предложение на пошив штор.", terms: "Цены указаны в евро и включают НДС. Предоплата, срок изготовления и монтаж согласовываются при подтверждении." },
    lv: { greeting: "Labdien, {имя}! Nosūtām piedāvājumu aizkaru šūšanai.", terms: "Cenas norādītas eiro, ar PVN. Avanss, izgatavošanas termiņš un montāža tiek saskaņoti apstiprinot piedāvājumu." },
    en: { greeting: "Hello {имя}! Here is our offer for custom curtains.", terms: "Prices are in euro and include VAT. Prepayment, production time and installation are agreed upon confirmation." },
  },
  "homestory.reviewUrl": "",
  "polar.reviewUrl": "",
  "homestory.company": { name: "", regNo: "", vatNo: "", address: "", phone: "", email: "", iban: "", bank: "", showBank: false },
  "homestory.calc": { foldFactor: 2, reservePercent: 10, roundStep: 0.5 },
  "homestory.dealSeq": 0,
  "polar.resources": [
    { key: "cold", name: "Холодная купель", capacity: 1 },
    { key: "sauna", name: "Сауна", capacity: 1 },
    { key: "breath", name: "Дыхание", capacity: 1 },
  ],
  "polar.hours": {
    mon: allDays("08:00", "22:00"), tue: allDays("08:00", "22:00"), wed: allDays("08:00", "22:00"), thu: allDays("08:00", "22:00"),
    fri: allDays("08:00", "22:00"), sat: allDays("08:00", "22:00"), sun: allDays("08:00", "22:00"),
  },
  "polar.hoursConfirmed": false,
  "polar.services": [
    { key: "cold", name: "Холодная купель", resourceKey: "cold", durationMin: 60, price: null },
    { key: "sauna", name: "Сауна", resourceKey: "sauna", durationMin: 60, price: null },
    { key: "breath", name: "Дыхание", resourceKey: "breath", durationMin: 60, price: null },
  ],
  "polar.passTypes": [
    { key: "p5", title: "5 сеансов", sessions: 5, validDays: 90, price: null },
    { key: "p10", title: "10 сеансов", sessions: 10, validDays: 90, price: null },
  ],
  "polar.noShowPolicy": { createTask: true, prepayRequired: false },
  "polar.altegioParallel": true,
  "polar.clientMessagesBy": "altegio",
  sendingWindow: { fromHour: 9, toHour: 20 },
  "content.pillars": [],
  "content.threads_week": [],
  "content.trend_sources": {},
  "content.trend_prefs": { youtubeQueries: [] },
  "seo.calendar": { topics: [], updatedAt: null },
  "pool.ai": { describePeopleless: true },
  "video.claudeStyle": { guide: "", examples: [], learnedRules: [] },
  "pool.bot": { defaultBusiness: "ask", peopleDefault: "unknown" },
  "pool.groups": { chats: [] },
  tracking: {
    conversionsPaused: false, pausedBy: null, pausedAt: null, lookbackPolar: 14, lookbackHomestory: 60, leadHoldMinutes: 60, callNumbers: [],
    retention: { ipDays: 7, touchMonths: 13, conversionMonths: 24, callMonths: 13 },
  },
  "migration.plan": { startDay: "", whatsappDay: "", finalDay: "", offDay: "" },
  "migration.checklist": { done: {} },
  rules: {
    new_lead: { enabled: true, offsetMin: 15, text: "Ответить на новую заявку" },
    measure_reminder: { enabled: true, offsetMin: -24 * 60, text: "Напомнить о замере: {имя}, {дата}" },
    quote_followup: { enabled: true, offsetMin: 3 * 24 * 60, text: "{имя}, добрый день! Удалось ли ознакомиться с нашим предложением? Готовы ответить на вопросы." },
    no_show: { enabled: true, offsetMin: 30, text: "{имя}, мы вас сегодня ждали. Всё в порядке? Можем перенести запись." },
    debt: { enabled: true, offsetMin: 3 * 24 * 60, text: "{имя}, напоминаем об остатке по заказу №{номер}: {сумма}." },
  },
};
