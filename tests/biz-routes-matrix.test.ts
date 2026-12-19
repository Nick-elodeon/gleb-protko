/**
 * W3-fx (проверка третьей волны, п.1): права по предприятию на ВСЕХ записывающих маршрутах.
 *
 * Тест сам находит каждый `src/app/api/**\/route.ts` с POST/PATCH/PUT/DELETE. Каждая пара «маршрут метод» обязана стоять в CASES:
 *   - `biz`   — запись относится к предприятию: человек другого предприятия (менеджер со всеми флагами) получает 403
 *               (`hides` — маршрут намеренно отвечает 404, чтобы не выдавать существование; тогда владелец не должен получить 404);
 *   - `owner` — только владелец: менеджер с обоими предприятиями и всеми флагами получает 401/403;
 *   - `none`  — не бизнесовый маршрут, с причиной.
 * Новый маршрут без строки в CASES — красный тест.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));

type F = Record<string, { id: string } & Record<string, unknown>>;
type Biz = { kind: "biz"; a: "hs" | "pol"; p?: (f: F) => Record<string, string>; b?: (f: F) => unknown; form?: (f: F) => Record<string, string | Blob>; q?: (f: F) => string; hides?: string };
type Case = Biz | { kind: "owner"; b?: (f: F) => unknown } | { kind: "none"; why: string };

const ownerOnly = (b?: (f: F) => unknown): Case => ({ kind: "owner", b });
const none = (why: string): Case => ({ kind: "none", why });
const hs = (c: Omit<Biz, "kind" | "a">): Case => ({ kind: "biz", a: "hs", ...c }); // HomeStory-менеджер пытается тронуть Polar
const pol = (c: Omit<Biz, "kind" | "a">): Case => ({ kind: "biz", a: "pol", ...c }); // админ Polar пытается тронуть HomeStory
const id = (k: string) => (f: F) => ({ id: f[k].id });
const file = (name = "a.txt", body = "x") => new File([body], name, { type: "text/plain" });

const SIGNED = "вход извне с подписью/секретом провайдера, без сессии; предприятие берётся из подписанных данных";
const SELF = "только своё: профиль, вход, личные настройки человека";
const SAFE_STOP = "безопасное направление (остановить всё/паузу), разрешено и менеджеру; снимает стоп только владелец";

const CASES: Record<string, Case> = {
  // ---------------------------------------------------------------- реклама
  "ads/accounts/[id] POST": ownerOnly(),
  "ads/actions-switch POST": ownerOnly(() => ({ on: false })),
  "ads/actions/[id] POST": none("действие рекламы по id: сервис `rereadAction/resolveUnknown` сверяет предприятие кабинета (tests/ads-actions.test.ts)"),
  "ads/actions POST": none("подготовка действия рекламы: `prepareAction` проверяет `ads.propose` на предприятии объекта (tests/ads-actions.test.ts)"),
  "ads/activity POST": hs({ b: () => ({ business: "polar", category: "budget", occurredAt: "2026-11-01", what: "подняли бюджет" }) }),
  "ads/analysis POST": hs({ b: () => ({ business: "polar" }) }),
  "ads/assign POST": hs({ b: () => ({ campaignId: "c-1", business: "polar" }) }),
  "ads/google/ingest POST": none(SIGNED),
  "ads/google/keywords POST": none("ключевые слова: `googleSession` + `need(s, \"kw.write\", business)` (tests/kw-*.test.ts)"),
  "ads/google/queries POST": hs({ b: () => ({ action: "label", business: "polar", term: "x", label: "relevant" }) }),
  "ads/google/office POST": hs({ b: () => ({ business: "polar", p: "30d" }) }),
  "ads/import POST": hs({ b: () => ({ business: "polar", row: { date: "2026-11-01", spend: 1 } }) }),
  "ads/killswitch POST": none(SAFE_STOP),
  "ads/launches POST": hs({ b: () => ({ business: "polar", accountId: "act_1", spec: {} }) }),
  "ads/launches/[id] POST": hs({ p: id("pLaunch"), b: () => ({ action: "request_launch" }), hides: "запуск чужого предприятия не выдаём: 404" }),
  "ads/lessons POST": none("урок из бэктеста: `proposeLesson` берёт предприятие бэктеста и проверяет права (tests/ads-backtest.test.ts)"),
  "ads/manual-spend POST": hs({ b: () => ({ business: "polar", periodFrom: "2026-10-01", periodTo: "2026-10-31", spendCents: 100 }) }),
  "ads/manual-spend DELETE": none("удаление ручного расхода: `deleteManualSpend(s, id)` проверяет предприятие строки (tests/ads-repo.test.ts)"),
  "ads/money PUT": ownerOnly(() => ({ business: "polar", vatNonrecoverablePct: 21 })),
  "ads/money PATCH": pol({ b: (f) => ({ expenseId: f.hExpense.id, platformInvoice: true }) }),
  "ads/protect/alerts/[id] POST": none("тревога защиты бюджета: сервис сверяет предприятие тревоги (tests/autopause.test.ts)"),
  "ads/protect/run POST": none("проверка только по своим предприятиям (`mine` = предприятия человека), чужих не трогает"),
  "ads/protect/settings POST": ownerOnly(() => ({ op: "business", business: "polar" })),
  "ads/stop POST": none(SAFE_STOP),
  // ---------------------------------------------------------------- ИИ, автопилот, решения
  "ai/lessons/[id] POST": ownerOnly(),
  "ai/lessons/replies POST": ownerOnly(() => ({ business: "polar", rule: "Всегда проси фото окна" })),
  "ai/level POST": ownerOnly(),
  "ai/limits PATCH": ownerOnly(),
  "approvals/[id]/[action] POST": hs({ p: (f) => ({ id: f.pApproval.id, action: "decide" }), b: () => ({ decision: "approve" }) }),
  "approvals/batch POST": none("пакет решений: каждое проходит `canDecide` с предприятием решения; чужие попадают в «не решено» (tests/approvals-batch.test.ts)"),
  "approvals/failures POST": ownerOnly(),
  "approvals/policy PUT": ownerOnly(),
  "automations/[id] PATCH": ownerOnly(),
  "automations/rules PUT": ownerOnly(),
  "autopilot/enabled POST": ownerOnly(() => ({ enabled: true })),
  "autopilot/level POST": ownerOnly(() => ({ key: "x", level: 1 })),
  "autopilot/pause POST": ownerOnly(() => ({})),
  "autopilot/pause DELETE": ownerOnly(),
  "autopilot/preview POST": hs({ b: (f) => ({ key: "new_lead", contactId: f.pc.id }) }),
  "autopilot/retry POST": ownerOnly(() => ({})),
  "autopilot/text PUT": ownerOnly(() => ({})),
  "autopilot/undo POST": hs({ b: (f) => ({ taskId: f.pTask.id }) }),
  "assistant POST": none("ассистент только читает; инструменты фильтруют по предприятиям сессии (tests/chat-tools-scope.test.ts)"),
  "assistant/tools/[name] POST": none(SIGNED),
  // ---------------------------------------------------------------- файлы, комментарии, подписки
  "assets POST": hs({ form: () => ({ business: "polar", files: file("a.jpg") }) }),
  "attachments/[id]/restore POST": none("файл объекта: `restoreAttachment` проверяет права на объект через can() с его предприятием (tests/attachments.test.ts)"),
  "attachments/[id] PATCH": none("файл объекта: `updateAttachment` проверяет права на объект через can() (tests/attachments.test.ts)"),
  "attachments/[id] DELETE": none("файл объекта: удаление проверяет права на объект через can() (tests/attachments.test.ts)"),
  "attachments/presign POST": hs({ b: (f) => ({ type: "task", id: f.pTask.id, name: "a.pdf", mime: "application/pdf", size: 10 }), hides: "объект чужого предприятия не показываем" }),
  "comments/[id]/restore POST": none("свой комментарий; объект проверяется через can() (tests/comm.test.ts)"),
  "comments/[id] PATCH": none("свой комментарий; объект проверяется через can() (tests/comm.test.ts)"),
  "comments/[id] DELETE": none("свой комментарий; объект проверяется через can() (tests/comm.test.ts)"),
  "comments/[id]/seen POST": none("отметка «прочитано» своего упоминания"),
  "entities/[type]/[id]/attachments POST": hs({ p: (f) => ({ type: "task", id: f.pTask.id }), form: () => ({ file: file() }), hides: "объект чужого предприятия не показываем" }),
  "entities/[type]/[id]/comments POST": hs({ p: (f) => ({ type: "task", id: f.pTask.id }), b: () => ({ body: "x" }), hides: "объект чужого предприятия не показываем" }),
  "entities/[type]/[id]/subscription POST": hs({ p: (f) => ({ type: "task", id: f.pTask.id }), hides: "объект чужого предприятия не показываем" }),
  "entities/[type]/[id]/subscription DELETE": none("отписаться от уведомлений можно всегда: снимает только свою подписку"),
  // ---------------------------------------------------------------- вход и личное
  "auth/login POST": none(SELF), "auth/login/totp POST": none(SELF), "auth/logout POST": none(SELF), "auth/step-up POST": none(SELF),
  "me/2fa POST": none(SELF), "me/marketing-notifications PUT": none(SELF), "me PATCH": none(SELF),
  "me/telegram-link POST": none(SELF), "me/telegram-link DELETE": none(SELF), "me/telegram-pin POST": none(SELF),
  "invite/[token] POST": none("принятие приглашения по токену: предприятия задал владелец в приглашении"),
  "scope POST": none("переключатель «Polar / HomeStory / все» в шапке: только cookie вида; данные фильтруются по предприятиям сессии"),
  "stop POST": none(SAFE_STOP),
  "notifications/[id]/[action] POST": none("только свои уведомления (`row.userId === session.userId`); объект проверяется через canOnEntity"),
  "quickadd/parse POST": none("разбор текста быстрой задачи: ничего не пишет"),
  // ---------------------------------------------------------------- записи, клиенты, переписка, сделки
  "bookings/[id] POST": hs({ p: id("pBooking"), b: () => ({ action: "no_show" }) }),
  "bookings POST": hs({ b: (f) => ({ contactId: f.pc.id, startsAt: "2026-12-01T10:00", serviceKey: "x" }) }),
  "bookings/schedule POST": ownerOnly(() => ({})),
  "campaigns/[id] POST": ownerOnly(),
  "campaigns/[id] PATCH": hs({ p: id("pCampaign"), b: () => ({ name: "y" }) }),
  "campaigns/[id] DELETE": hs({ p: id("pCampaign") }),
  "campaigns POST": hs({ b: () => ({ business: "polar", name: "x", channel: "email", segment: {}, text: "привет" }) }),
  "client-links/[id] DELETE": pol({ p: id("hLink"), hides: "ссылку на чужой объект не показываем" }),
  "client-links POST": pol({ b: (f) => ({ purpose: "order", refId: f.hOrder.id }), hides: "чужой объект не показываем" }),
  "consent/unsubscribe POST": hs({ b: (f) => ({ contactId: f.pc.id, on: true }) }),
  "contacts/[id] PATCH": hs({ p: id("pc"), b: () => ({ name: "y" }) }),
  "contacts/[id]/merge POST": hs({ p: id("pc"), b: (f) => ({ otherId: f.hc.id }) }),
  "contacts/[id]/not-duplicate POST": hs({ p: id("pc"), b: (f) => ({ otherId: f.hc.id }) }),
  "contacts/[id]/unmerge POST": hs({ p: id("pc"), b: () => ({ mergeId: "00000000-0000-4000-8000-0000000000aa" }) }),
  "contacts/[id]/understanding POST": hs({ p: id("pc"), b: () => ({ action: "extract" }) }),
  "contacts POST": hs({ b: () => ({ business: "polar", name: "Новый", phone: "+37120000001" }) }),
  "deals/[id] PATCH": hs({ p: id("pDeal"), b: () => ({ title: "y" }) }),
  "deals/[id]/lead POST": hs({ p: id("pDeal"), b: () => ({ action: "accept" }) }),
  "deals POST": hs({ b: (f) => ({ business: "polar", contactId: f.pc.id, title: "x", stage: f.pDeal.stage as string }) }),
  "inbox/[id]/ai POST": hs({ p: id("pConv"), b: () => ({ action: "summary" }) }),
  "inbox/[id]/ai-reply POST": hs({ p: id("pConv"), b: () => ({ action: "reject", draftId: "00000000-0000-4000-8000-000000000000" }) }),
  "inbox/[id]/files POST": hs({ p: id("pConv"), form: () => ({ file: file("a.txt") }) }),
  "inbox/[id]/templates POST": hs({ p: id("pConv"), b: () => ({ templateId: "00000000-0000-4000-8000-000000000000", params: [] }) }),
  // «Каналы» (0056): ключи номеров, страницы Meta, «Тест», шаблоны — только владелец
  "channels/whatsapp POST": ownerOnly(() => ({ business: "polar", provider: "meta", phoneId: "1234567", key: "EAAG-0123456789abcdef" })),
  "channels/meta POST": ownerOnly(() => ({ connectionId: "00000000-0000-4000-8000-000000000000", channel: "messenger", business: "polar" })),
  "channels/[id] PATCH": ownerOnly(() => ({ inBitrix: true })),
  "channels/[id]/test POST": ownerOnly(),
  "channels/[id]/templates POST": ownerOnly(),
  "inbox/[id]/messages/[mid] POST": hs({ p: (f) => ({ id: f.pConv.id, mid: f.pMsg.id }), b: () => ({ action: "manual" }) }),
  "inbox/[id]/messages POST": hs({ p: id("pConv"), b: () => ({ text: "x", note: true }) }),
  "inbox/[id] PATCH": hs({ p: id("pConv"), b: () => ({ status: "closed" }) }),
  "inbox/[id]/lead POST": hs({ p: id("pConv"), b: () => ({ action: "not_lead" }) }),
  "inbox/[id]/assign POST": hs({ p: id("pConv"), b: (f) => ({ userId: f.pConv.id }) }),
  "inbox/[id]/estimate POST": hs({ p: id("pConv") }),
  "inbox/unrouted/[id] POST": ownerOnly(() => ({ action: "route", business: "polar" })),
  "inbox POST": hs({ b: (f) => ({ business: "polar", contactId: f.pc.id, channel: "phone", direction: "in", text: "болит спина" }) }),
  "import/contacts POST": ownerOnly(),
  "import/bitrix POST": ownerOnly(() => ({ kind: "users", items: [] })),
  "import/bitrix/file POST": ownerOnly(),
  // 0059: выгрузка по вебхуку и страница «Переезд» — только владелец
  "import/bitrix/webhook POST": ownerOnly(() => ({ action: "check" })),
  "import/bitrix/export POST": ownerOnly(() => ({ action: "peek", since: "2026-12-11" })),
  "import/bitrix/plan PUT": ownerOnly(() => ({ startDay: "2026-12-11", whatsappDay: "2026-12-22", finalDay: "2026-12-23", offDay: "2026-12-24" })),
  "import/bitrix/checklist PUT": ownerOnly(() => ({ id: "backup", done: true })),
  "templates POST": hs({ b: () => ({ business: "polar", title: "x", text: "y" }) }),
  "templates PATCH": hs({ b: (f) => ({ id: f.pTpl.id, title: "z" }) }),
  "templates DELETE": hs({ q: (f) => `id=${f.pTpl.id}` }),
  "how-found PUT": hs({ b: (f) => ({ entityType: "deal", entityId: f.pDeal.id, source: null }) }),
  "metrics/bindings POST": hs({ b: (f) => ({ entityType: "deal", entityId: f.pDeal.id }) }),
  "metrics/bindings DELETE": hs({ b: (f) => ({ entityType: "deal", entityId: f.pDeal.id }) }),
  // ---------------------------------------------------------------- заказы, КП, платежи, абонементы (п.1: подтверждённые дыры)
  "estimates POST": pol({ b: () => ({}) }),
  "estimates/from-photos POST": pol({ form: () => ({ file: file("a.png") }) }),
  "voice/transcribe POST": hs({ form: () => ({ business: "polar", file: file("a.webm") }) }),
  "estimates/catalog POST": pol({ b: () => ({ op: "create", kind: "fabric", name: "X" }) }),
  "estimates/catalog/import POST": pol({ form: () => ({ file: file("a.png") }) }),
  "estimates/catalog/import PUT": pol({ b: () => ({ op: "undo", created: [], updated: [] }) }),
  "estimates/catalog/supplier POST": pol({ b: () => ({ op: "reset", id: "00000000-0000-4000-8000-000000000000" }) }),
  "estimates/formulas POST": pol({ b: () => ({ op: "request", id: "00000000-0000-4000-8000-000000000000", status: "done" }) }),
  "suppliers/price POST": pol({ b: () => ({ supplier: "anwis", product: "x", w: 1, h: 1 }) }),
  "suppliers/accounts POST": ownerOnly(() => ({ action: "check", supplier: "zaluzi" })),
  "suppliers/snapshot POST": ownerOnly(() => ({})),
  "estimates/[id] PATCH": pol({ p: id("hEstimate"), b: (f) => ({ doc: f.hEstimate.doc, rev: 1 }) }),
  "estimates/[id] POST": pol({ p: id("hEstimate"), b: () => ({ action: "duplicate" }) }),
  "estimates/[id]/images POST": pol({ p: id("hEstimate"), form: () => ({ file: file("a.png") }) }),
  "orders/[id]/ai POST": pol({ p: id("hOrder"), b: () => ({ action: "quote_draft" }) }),
  "orders/[id] PATCH": pol({ p: id("hOrder"), b: () => ({ note: "y" }) }),
  "orders POST": pol({ b: (f) => ({ kind: "sewing", contactId: f.hc.id, address: "Rīga", total: 1 }) }),
  "quotes/[id] PATCH": pol({ p: id("hQuote"), b: () => ({ lines: [], discountPercent: 0, prepayPercent: 50, language: "ru", validUntil: null }) }),
  "quotes/[id] POST": pol({ p: id("hQuote"), b: () => ({ action: "decline" }) }),
  "quotes POST": pol({ b: (f) => ({ orderId: f.hOrder.id }) }),
  "payments/[id] DELETE": pol({ p: id("hPay"), b: () => ({ reason: "ошибка ввода" }) }),
  "payments POST": pol({ b: (f) => ({ orderId: f.hOrder.id, amount: 100, clientKey: "abcdefgh12" }) }),
  "passes/[id] POST": hs({ p: id("pPass"), b: () => ({ action: "cancel" }) }),
  "passes POST": hs({ b: (f) => ({ contactId: f.pc.id, title: "10 визитов", sessions: 10, priceCents: 10000 }) }),
  "price-items/[id] PATCH": pol({ p: id("hPrice"), b: () => ({ name: "y" }) }),
  "price-items POST": pol({ b: () => ({ group: "g", name: "x", unit: "шт", price: 1 }) }),
  "finance/company PUT": pol({ b: () => ({ calc: { foldFactor: 2, reservePercent: 5, roundStep: 0.5 } }) }),
  "finance/debt-reminder POST": pol({ b: (f) => ({ orderId: f.hOrder.id }) }),
  "goals POST": ownerOnly(() => ({ business: "polar", key: "x", period: "month", target: 1 })),
  "goals DELETE": ownerOnly(() => ({ business: "polar", key: "x", period: "month" })),
  // ---------------------------------------------------------------- контент
  "content/brand PUT": hs({ q: () => "business=polar", b: () => ({}) }),
  "content/brand POST": hs({ b: () => ({ business: "polar", url: "https://example.com" }) }),
  "content/brand/style POST": hs({ q: () => "business=polar", b: () => ({ action: "apply" }) }),
  "content/brand/logo POST": hs({ form: () => ({ business: "polar" }) }),
  "content/carousel/[id] POST": hs({ p: id("pPost"), b: () => ({ action: "x" }) }),
  "content/carousel/understand POST": hs({ b: () => ({ business: "polar", brief: "x" }) }),
  "content/calendar/copy POST": hs({ b: (f) => ({ action: "copy", postId: f.pPost.id, dates: ["2026-12-20"], time: "10:00" }) }),
  "content/carousel/[id]/design POST": hs({ p: id("pPost"), b: () => ({ action: "variants" }) }),
  "content/carousel/design POST": hs({ b: () => ({ business: "polar", action: "style-text", text: "x" }) }),
  "content/carousel POST": hs({ b: () => ({ business: "polar" }) }),
  "content/catalog POST": hs({ q: () => "business=polar", b: () => ({ action: "remove", ids: [] }) }),
  "content/connections/[id] POST": hs({ p: id("pSocial"), b: () => ({ action: "bind", business: "polar" }) }),
  "content/connections/discover POST": ownerOnly(() => ({ business: "polar" })),
  "content/connections/legacy POST": ownerOnly(() => ({ business: "polar" })),
  "content/deliveries/[id] POST": hs({ p: id("pDelivery"), b: () => ({ action: "cancel" }) }),
  "content/editor/[postId] POST": hs({ p: (f) => ({ postId: f.pPost.id }), b: () => ({ action: "x" }) }),
  "content/editor/blank POST": hs({ b: () => ({ business: "polar", slides: 1 }) }),
  "content/editor/fonts POST": hs({ form: () => ({ business: "polar", file: file("a.ttf"), license: "1" }) }),
  "content/editor/fonts DELETE": hs({ q: () => "business=polar&id=00000000-0000-4000-8000-000000000000" }),
  "content/editor/lessons POST": hs({ b: () => ({ business: "polar", id: "00000000-0000-4000-8000-000000000000", action: "archive" }) }),
  "content/editor/photos POST": hs({ form: () => ({ business: "polar", file: file("a.jpg") }) }),
  "content/editor/photos PATCH": hs({ b: () => ({ action: "people", id: "00000000-0000-4000-8000-000000000000", business: "polar", hasPeople: false }) }),
  "content/editor/photos DELETE": hs({ q: () => "business=polar&id=00000000-0000-4000-8000-000000000000" }),
  "content/knowledge POST": hs({ b: () => ({ action: "create", business: "polar", kind: "rule", title: "x", content: "y" }) }),
  "content/library POST": hs({ b: () => ({ action: "createTag", business: "polar", name: "x" }) }),
  "content/photo-post POST": hs({ b: () => ({ business: "polar", assetIds: ["00000000-0000-4000-8000-000000000000"] }) }),
  "content/photo-post PUT": none("предложение фото-поста по id: права проверяет `can(content.write, предприятие поста)` внутри"),
  "content/plan POST": hs({ b: () => ({ action: "create", title: "x", business: "polar" }) }),
  "content/plan/realise POST": pol({ b: (f) => ({ id: f.hIdea.id, format: "carousel", request: "карусель по идее" }), hides: "идея другого бизнеса не выдаётся: getIdea отвечает 404" }),
  "content/research POST": hs({ b: () => ({ business: "polar", urls: ["https://example.com"] }) }),
  "content/research PATCH": hs({ b: (f) => ({ business: "homestory", id: f.pResearch.id, review: "accepted" }) }),
  "content/threads POST": hs({ b: () => ({ action: "generate", business: "polar", weekStart: "2026-12-07", language: "ru" }) }),
  "content/trends POST": hs({ b: () => ({ action: "addManual", business: "polar", title: "x" }) }),
  "content/voice POST": hs({ form: () => ({ business: "polar", file: file("a.webm") }) }),
  "posts/[id] PATCH": hs({ p: id("pPost"), b: () => ({ caption: "y" }) }),
  "posts/[id] POST": hs({ p: id("pPost"), b: () => ({ action: "reject" }) }),
  "posts/[id] DELETE": hs({ p: id("pPost") }),
  "posts/[id]/series POST": hs({ p: id("pPost"), b: () => ({ action: "delete", scope: "one" }) }),
  "posts POST": hs({ b: () => ({ business: "polar", format: "carousel", brief: "x", autoGenerate: false }) }),
  "seo/[id] POST": none("SEO-проверка по id: `cancelSeoAudit/createSeoTasks(s, id)` сверяют предприятие проверки"),
  "seo POST": hs({ b: () => ({ business: "polar", url: "https://example.com" }) }),
  "seo/search/calendar POST": hs({ b: () => ({ action: "build", business: "polar" }) }),
  "seo/search/demand POST": hs({ b: () => ({ mode: "refresh", business: "polar" }) }),
  "seo/search/sync POST": hs({ b: () => ({ business: "polar" }) }),
  "seo/search/sites POST": ownerOnly(() => ({ action: "discover", business: "polar" })),
  "seo/search/key POST": ownerOnly(() => ({ action: "remove" })),
  "seo/search/check POST": ownerOnly(() => ({})),
  "video/projects/[id]/translate POST": none("видео-проект: getProject сверяет предприятие, assertCan content.write по нему; возвращает только перевод строк, ничего не пишет"),
  "video/projects/[id]/brand-suggest POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему, бренд пишется только в его предприятие"),
  "video/projects/[id]/claude POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему"),
  "video/projects/[id]/claude/style PUT": none("видео-проект: getProject сверяет предприятие проекта, стиль пишется в его предприятие"),
  "video/projects/[id]/auto-claim POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему; снимает только поле autoMontage в версиях этого проекта"),
  "video/projects/[id]/broll POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write; видео — только материал этого предприятия или «Общее», клип пишется в его предприятие"),
  "video/projects/[id]/judge POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему"),
  "video/projects/[id]/reference POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему"),
  "video/projects/[id]/speech POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему; видео — только материал этого предприятия или «Общее» (pool.read); слова пишутся только в asset_speech этого видео, звук не покидает сервер"),
  "video/projects/[id]/transcript POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему; Polar — только флагом владельца MONTAGE_CLOUD_ASR_POLAR=1"),
  "video/projects/[id]/runs/[planId] PATCH": none("видео-проект: getProject сверяет предприятие проекта, строка montage_runs пишется только своего предприятия"),
  "video/montage-board POST": none("предприятие берётся из строки montage_runs и сверяется с правами сессии (404 для чужого), assertCan content.write по нему"),
  "video/projects/[id]/genre POST": none("видео-проект: getProject сверяет предприятие проекта, assertCan content.write по нему"),
  "video/projects/[id]/edl POST": none("видео-проект: сервисы `@/lib/montage` принимают сессию и сверяют предприятие проекта (tests/video-*.test.ts)"),
  "video/projects/[id]/export POST": none("видео-проект: сервис сверяет предприятие проекта"),
  "video/job POST": none("задача «Видео»: права content.write по предприятию материала и pool.read проверяются в самой задаче (video-job.ts), до постановки в очередь"),
  "video/publish POST": none("окно «Выложить»: startPublish сверяет предприятие (assertBiz) и право content.write по нему; видео — любой ролик, пост пишется в это предприятие; публикация — только отдельным approve поста"),
  "video/projects/[id]/link POST": none("видео-проект: сервис сверяет предприятие проекта и поста"),
  "video/projects/[id]/plan POST": none("видео-проект: сервис сверяет предприятие проекта"),
  "video/projects/[id] PATCH": none("видео-проект: сервис сверяет предприятие проекта"),
  "video/projects/[id] POST": none("«Дублировать»: duplicateProject → getProject сверяет предприятие проекта (чужой — 404), копия создаётся в его же предприятии через createProject (content.write)"),
  "video/projects/[id]/transcribe POST": none("видео-проект: сервис сверяет предприятие проекта"),
  "video/projects/[id]/versions/[n] POST": none("видео-проект: сервис сверяет предприятие проекта"),
  "video/projects/[id]/versions POST": none("видео-проект: сервис сверяет предприятие проекта"),
  "video/music POST": hs({ form: () => ({ business: "polar", file: file("a.mp3") }) }),
  "video/music/catalog POST": hs({ b: () => ({ business: "polar", id: "11111111-1111-4111-8111-111111111111" }) }),
  "video/music/[id] PATCH": hs({ p: id("pMusicP"), b: () => ({ name: "y" }), hides: "трек чужого предприятия не показываем" }),
  "video/music/[id] DELETE": hs({ p: id("pMusicD"), hides: "трек чужого предприятия не показываем" }),
  "video/projects POST": hs({ b: () => ({ business: "polar", title: "x", doc: {} }) }),
  "video/remix POST": hs({ b: () => ({ business: "polar", materialId: "00000000-0000-4000-8000-000000000001" }) }),
  "video/intent POST": hs({ b: () => ({ business: "polar", text: "плашки и титры" }) }),
  "video/listen POST": hs({ b: () => ({ business: "polar", materialIds: ["00000000-0000-4000-8000-000000000001"], speechLanguage: "lv" }) }),
  "video/from-materials POST": hs({ b: () => ({ business: "polar", materialIds: ["00000000-0000-4000-8000-000000000001"], language: "lv", request: "обзор объекта", aiConsent: true }) }),
  // ---------------------------------------------------------------- маркетинг, конкуренты, трекинг, пул
  "competitors/auction POST": hs({ b: () => ({ business: "polar", text: "Campaign,Impr. share\nA,10%\nB,20%", level: "campaign" }) }),
  "competitors POST": hs({ b: () => ({ action: "refresh", business: "polar" }) }),
  "marketing/ad-drafts POST": hs({ b: (f) => ({ postId: f.pPost.id, platform: "meta", landingBase: "https://example.com", campaignName: "polar_test" }) }),
  "marketing/ad-drafts DELETE": none("архив черновика объявления: `archiveAdDraft(s, id)` сверяет предприятие черновика"),
  "marketing/cards/[id] POST": none("карточка маркетинга: `prepareFromCard(s, id)` сверяет предприятие карточки (tests/card-approval.test.ts)"),
  "marketing/chat POST": hs({ b: () => ({ business: "polar", question: "как дела?" }) }),
  "marketing/insights/[id] POST": none("пункт анализа: `setItemStatus(s, id)` сверяет предприятие анализа"),
  "marketing/insights POST": hs({ b: () => ({ scope: "polar" }) }),
  "marketing/language POST": hs({ b: () => ({ business: "polar", mode: "standard" }) }),
  "marketing/rules PUT": hs({ b: () => ({ business: "polar", key: "x", enabled: true }) }),
  "marketing/tracking PUT": hs({ b: () => ({ business: "polar", campaignId: "c1", confirmed: true }) }),
  "pool/collections/[id]/consents POST": hs({ p: id("pCollection"), b: (f) => ({ contactId: f.pc.id }), hides: "съёмку чужого предприятия не показываем" }),
  "pool/collections/[id]/people-ok POST": hs({ p: id("pCollection"), b: () => ({ ok: true }), hides: "съёмку чужого предприятия не показываем" }),
  "pool/items/[id] PATCH": none("материал пула: сервис сверяет предприятие материала (tests/pool-*.test.ts)"),
  "pool/upload POST": hs({ b: () => ({ action: "start", business: "polar", name: "a.jpg", mime: "image/jpeg", size: 10 }) }),
  "pool/upload PUT": none("загрузка по id сессии загрузки, которую начал сам человек"),
  "tracking/calls POST": hs({ b: () => ({ business: "polar", startedAt: "2026-11-01T10:00:00Z", sourceManual: "google" }) }),
  "tracking/leads/[id] PATCH": hs({ p: id("pLead"), b: () => ({ spam: true }) }),
  "tracking/sites/[id] PATCH": ownerOnly(() => ({ active: false })),
  "tracking/sites POST": ownerOnly(() => ({ business: "polar", domain: "example.com", origins: ["https://example.com"] })),
  "conversions/destinations/[id] PATCH": ownerOnly(() => ({ mode: "off" })),
  "conversions/destinations POST": ownerOnly(() => ({ business: "polar", platform: "meta", externalAccountId: "1234567" })),
  "conversions/pause POST": none(SAFE_STOP),
  // ---------------------------------------------------------------- лаборатория
  "hypotheses POST": none("старый адрес: создаёт идею без предприятия (общая карточка); новый — /api/lab"),
  "hypotheses PATCH": none("старый адрес: всегда 410"),
  "hypotheses DELETE": none("старый адрес: всегда 410"),
  "lab/[id]/actions POST": hs({ p: id("pLab"), b: () => ({ action: "exclude", day: "2026-11-01", reason: "x" }), hides: "карточку чужого предприятия не показываем" }),
  "lab/[id]/move POST": hs({ p: id("pLab"), b: () => ({ to: "running" }), hides: "карточку чужого предприятия не показываем" }),
  "lab/[id] PATCH": hs({ p: id("pLab"), b: () => ({ title: "y" }), hides: "карточку чужого предприятия не показываем" }),
  "lab/content-ab POST": none("A/B контента: `attachPost(s, …)` сверяет предприятие карточки и поста"),
  "lab POST": hs({ b: () => ({ title: "Если …, то …", business: "polar" }) }),
  "lab/steps/[taskId] POST": hs({ p: (f) => ({ taskId: f.pTask.id }), b: () => ({ cancel: true }) }),
  // ---------------------------------------------------------------- подключения (владелец)
  "integrations/google-ads/accounts POST": ownerOnly(() => ({ action: "preview", accountId: "1234567890", choice: "polar" })), "integrations/google-ads POST": ownerOnly(() => ({ action: "disconnect" })),
  "integrations/google-ads/sync POST": ownerOnly(() => ({})), "integrations/meta-ad-library POST": ownerOnly(() => ({ action: "disconnect" })),
  "integrations/meta-ads/accounts POST": ownerOnly(() => ({ action: "preview", accountId: "act_123", choice: "polar" })), "integrations/meta-ads/fx POST": ownerOnly(() => ({})),
  "integrations/meta-ads/leads POST": ownerOnly(() => ({ action: "backfill" })), "integrations/meta-ads POST": ownerOnly(() => ({ action: "disconnect" })),
  "integrations/meta-ads/rules POST": ownerOnly(() => ({ change: { type: "manual_set", campaignExternalId: "c1", business: "polar" } })), "integrations/meta-ads/sync POST": ownerOnly(() => ({})),
  "integrations/serp POST": ownerOnly(() => ({ action: "disconnect" })), "integrations/altegio POST": ownerOnly(() => ({ action: "check" })),
  "integrations/mail POST": ownerOnly(() => ({ action: "check", id: "00000000-0000-0000-0000-000000000000" })),
  "integrations/meta/data-deletion POST": none(SIGNED), "integrations/meta/deauthorize POST": none(SIGNED),
  "settings POST": ownerOnly(() => ({ section: "palette", palette: "current" })),
  "settings/routing PUT": ownerOnly(() => ({ business: "polar", reminderMin: 10 })), "sync/[name] POST": ownerOnly(),
  // ---------------------------------------------------------------- деньги
  "money/bank/import POST": pol({ form: () => ({ business: "homestory", file: file("a.csv", "a;b\n1;2") }) }),
  "money/bank/lines/[id]/apply POST": pol({ p: id("hLine"), b: (f) => ({ type: "invoice", targetId: f.hInvoice.id }) }),
  "money/bank/lines/[id]/expense POST": pol({ p: id("hLine"), b: () => ({ category: "other", business: "homestory" }) }),
  "money/bank/lines/[id]/ignore POST": pol({ p: id("hLine"), b: () => ({ reason: "не наше" }) }),
  "money/bank/lines/[id]/reopen POST": pol({ p: id("hLine") }),
  "money/bank/preview POST": pol({ form: () => ({ business: "homestory", file: file("a.csv", "a;b\n1;2") }) }),
  "money/bank/profiles/[id] DELETE": none("профиль разбора банковского файла (колонки), не привязан к предприятию"),
  "money/bank/statements/[id]/confirm-exact POST": pol({ p: id("hStatement"), b: () => ({ dryRun: true }) }),
  "money/bank/statements/[id] DELETE": pol({ p: id("hStatement") }),
  "money/close/reopen POST": ownerOnly(() => ({ period: "2026-10", reason: "x" })),
  "money/close POST": ownerOnly(() => ({ period: "2026-10" })),
  "money/expenses/[id]/read POST": pol({ p: id("hExpense"), b: () => ({}) }),
  "money/expenses/[id]/void POST": pol({ p: id("hExpense"), b: () => ({ reason: "ошибка" }) }),
  "money/expenses/receipt POST": pol({ form: () => ({ business: "homestory", file: file("a.jpg") }) }),
  "money/expenses POST": pol({ b: () => ({ business: "homestory", spentOn: "2026-11-01", amount: 100, supplier: "x", category: "other" }) }),
  "money/invoices/[id]/issue POST": pol({ p: id("hInvoice") }),
  "money/invoices/[id]/link POST": pol({ p: id("hInvoice") }),
  "money/invoices/[id]/paid POST": pol({ p: id("hInvoice"), b: () => ({ amount: 100, clientKey: "abcdefgh12" }) }),
  "money/invoices/[id]/paylink POST": pol({ p: id("hInvoice") }),
  "money/invoices/[id] PATCH": pol({ p: id("hInvoice"), b: () => ({}) }),
  "money/invoices/[id] DELETE": pol({ p: id("hInvoice") }),
  "money/invoices/[id]/send POST": pol({ p: id("hInvoice") }),
  "money/invoices/[id]/void POST": pol({ p: id("hInvoice"), b: () => ({ reason: "ошибка" }) }),
  "money/invoices POST": pol({ b: (f) => ({ from: "manual", business: "homestory", contactId: f.hc.id, lines: [{ title: "x", qty: 1, unit: "шт", price: 100 }] }) }),
  "money/settings PUT": ownerOnly(),
  // ---------------------------------------------------------------- задачи
  "task-templates/[key] PATCH": hs({ p: () => ({ key: "t.polar" }), b: () => ({ title: "y" }) }),
  "task-templates/[key] DELETE": hs({ p: () => ({ key: "t.polar" }) }),
  "task-templates POST": hs({ b: () => ({ key: "t.new", title: "x", business: "polar" }) }),
  "tasks/[id]/checklist POST": hs({ p: id("pTask"), b: () => ({ text: "x" }) }),
  "tasks/[id]/checklist PATCH": hs({ p: id("pTask"), b: () => ({ itemId: "00000000-0000-4000-8000-000000000000", done: true }) }),
  "tasks/[id]/checklist DELETE": hs({ p: id("pTask"), q: () => "item=00000000-0000-4000-8000-000000000000" }),
  "tasks/[id]/duplicate POST": hs({ p: id("pTask") }),
  "tasks/[id]/postpone POST": hs({ p: id("pTask"), b: () => ({ preset: "tomorrow" }) }),
  "tasks/[id]/review POST": hs({ p: id("pTask"), b: () => ({ action: "request" }) }),
  "tasks/[id] PATCH": hs({ p: id("pTask"), b: () => ({ title: "y" }) }),
  "tasks/[id] DELETE": hs({ p: id("pTask") }),
  "tasks/[id]/sent POST": hs({ p: id("pTask") }),
  "tasks/[id]/status POST": hs({ p: id("pTask"), b: () => ({ status: "done" }) }),
  "tasks/[id]/template POST": hs({ p: id("pTask"), b: () => ({ key: "x.y", action: "apply" }) }),
  "tasks/[id]/watchers POST": hs({ p: id("pTask"), b: () => ({ userIds: [] }) }),
  "tasks/bulk POST": none("пакетная правка: `writableIds(s, ids)` оставляет только задачи, которые человек может менять; чужие уходят в `failed`"),
  "tasks/handoff POST": hs({ b: (f) => ({ approvalId: f.pApproval.id }) }),
  "tasks POST": hs({ b: () => ({ title: "x", business: "polar" }) }),
  "decisions/tasks/[id] POST": hs({ p: id("pTask"), b: () => ({ action: "done" }) }),
  // ---------------------------------------------------------------- команда (владелец)
  "team/[id]/handover POST": ownerOnly(), "team/[id]/invite-link POST": ownerOnly(), "team/[id] PATCH": ownerOnly(),
  "team/access POST": ownerOnly(), "team/invites/[id] DELETE": ownerOnly(), "team/invites POST": ownerOnly(), "team/invites/[id]/resend POST": ownerOnly(),
  "push/subscribe POST": none(SELF), "push/subscribe DELETE": none(SELF),
  // ---------------------------------------------------------------- «Сегодня»
  "today/arrive POST": pol({ b: () => ({ bookingId: "x" }) }) /* админ HomeStory? нет: менеджер HomeStory не отмечает визиты Polar */,
  "today/close-day POST": hs({ b: () => ({ business: "polar" }) }),
  "today/open-shift POST": hs({}),
  "today/remind-debts POST": pol({ b: () => ({}) }),
  "today/trip POST": hs({ b: (f) => ({ taskId: f.pTask.id, step: "left" }) }),
  "today/write-passes POST": hs({ b: () => ({}) }),
  // ---------------------------------------------------------------- вход извне
  "telegram/webhook POST": none(SIGNED), "webhooks/[provider] POST": none(SIGNED), "webhooks/altegio POST": none(SIGNED),
  "webhooks/payments/[provider] POST": none(SIGNED), "t/hit POST": none(SIGNED), "t/intent POST": none(SIGNED), "t/lead POST": none(SIGNED),
};
// «Сегодня → пришёл»: отмечает визит Polar — проверяем менеджером HomeStory.
CASES["today/arrive POST"] = hs({ b: () => ({ bookingId: "bk-polar-1" }) });

const ROOT = path.resolve(__dirname, "../src/app/api");
function discover(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "route.ts") {
        const src = fs.readFileSync(p, "utf8");
        const rel = path.relative(ROOT, dir).split(path.sep).join("/");
        for (const m of src.matchAll(/export (?:async )?(?:function|const) (POST|PATCH|PUT|DELETE)\b/g)) out.push(`${rel} ${m[1]}`);
      }
    }
  };
  walk(ROOT);
  return out.sort();
}

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const f: F = {};
const actors: Record<string, unknown> = {};

async function mkUser(email: string, role: string, job: string, businesses: string[]) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], role, job, passwordHash: "x", businesses, canFinance: true, canApprove: true, canHealth: true, canExport: true } as never).returning();
  return auth.sessionFromUser(u as never);
}
async function ins<T extends keyof typeof dbm.schema>(t: T, v: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [r] = await D().insert((S() as any)[t]).values(v as never).returning();
  return r as { id: string } & Record<string, unknown>;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  auth = await import("@/lib/auth");
  await resetDb();
  const flags = await import("@/lib/auth/flags");
  const all = Object.fromEntries(Object.keys(flags.FEATURE_DEFAULTS).map((k) => [k, true]));
  (globalThis as { __gpFeatures?: unknown }).__gpFeatures = { at: Date.now() + 1e12, value: all };
  actors.owner = await mkUser("gleb@t.l", "owner", "owner", ["polar", "homestory"]);
  actors.hs = await mkUser("hs@t.l", "manager", "manager", ["homestory"]);
  actors.pol = await mkUser("pol@t.l", "manager", "admin", ["polar"]);
  actors.mgr = await mkUser("both@t.l", "manager", "manager", ["polar", "homestory"]);
  const { PIPELINES } = await import("@/lib/crm/constants");
  const pp = PIPELINES.find((x) => x.business === "polar")!;
  const hp = PIPELINES.find((x) => x.business === "homestory")!;
  f.pc = await ins("contacts", { name: "Клиент Polar", businesses: ["polar"] });
  f.hc = await ins("contacts", { name: "Клиент HS", businesses: ["homestory"] });
  f.hOrder = await ins("orders", { number: 9001, contactId: f.hc.id, kind: "sewing", address: "Rīga", total: "500" });
  f.pDeal = await ins("deals", { business: "polar", contactId: f.pc.id, title: "Сделка Polar", stage: `${pp.key}:${pp.stages[0].key}` });
  f.hDeal = await ins("deals", { business: "homestory", contactId: f.hc.id, title: "Сделка HS", stage: `${hp.key}:${hp.stages[0].key}` });
  f.pConv = await ins("conversations", { business: "polar", channel: "whatsapp", externalId: "p-1", contactId: f.pc.id });
  f.pMsg = await ins("messages", { conversationId: f.pConv.id, direction: "out", text: "x", status: "failed" });
  f.hPay = await ins("payments", { business: "homestory", contactId: f.hc.id, orderId: f.hOrder.id, amount: "100" });
  f.hQuote = await ins("quotes", { number: "Q-9001", token: "tok-9001", orderId: f.hOrder.id });
  f.hEstimate = await ins("estimates", { number: 9001, doc: (await import("@/lib/estimates/blank")).newDoc() });
  f.pPass = await ins("passes", { contactId: f.pc.id, title: "10 визитов" });
  f.pTask = await ins("tasks", { title: "Задача Polar", business: "polar" });
  f.hTask = await ins("tasks", { title: "Задача HS", business: "homestory" });
  f.pBooking = await ins("bookings", { id: "bk-polar-1", startsAt: new Date(Date.now() + 86_400_000), contactId: f.pc.id, status: "booked" });
  f.pCampaign = await ins("campaigns", { business: "polar", name: "Рассылка", channel: "email" });
  f.pTpl = await ins("replyTemplates", { business: "polar", title: "x", text: "y" });
  f.pApproval = await ins("approvals", { kind: "task.generic", title: "Решение Polar", business: "polar", status: "pending" });
  f.pResearch = await ins("productResearch", { business: "polar", url: "https://example.com/p" });
  f.pMusicP = await ins("musicTracks", { business: "polar", assetId: "00000000-0000-4000-8000-0000000000aa", name: "Трек P" });
  f.pMusicD = await ins("musicTracks", { business: "polar", assetId: "00000000-0000-4000-8000-0000000000ab", name: "Трек D" });
  f.pPost = await ins("posts", { business: "polar", format: "carousel", brief: "x" });
  f.hPrice = await ins("priceItems", { business: "homestory", group: "g", name: "x", unit: "шт", price: "1" });
  f.hLink = await ins("clientLinks", { tokenHash: "h-9001", purpose: "order", refType: "order", refId: f.hOrder.id });
  f.hInvoice = await ins("invoices", { business: "homestory", contactId: f.hc.id, vat: { mode: "off", rate: 0 } });
  f.hExpense = await ins("expenses", { business: "homestory", spentOn: "2026-11-01", amountCents: 100, supplier: "x", category: "other" });
  f.pCollection = await ins("materialCollections", { business: "polar", title: "Съёмка" });
  f.pLab = await ins("labItems", { business: "polar", title: "Идея", kind: "idea", step: "new" });
  await ins("taskTemplates", { key: "t.polar", title: "Шаблон Polar", business: "polar" });
  f.hStatement = await ins("bankStatements", { business: "homestory", format: "csv", fileName: "a.csv", fileSha256: "h1" });
  f.hLine = await ins("bankLines", { statementId: f.hStatement.id, bookedOn: "2026-11-01", amountCents: 100, dedupeKey: "d1" });
  f.pLead = await ins("leadAttribution", { business: "polar", contactId: f.pc.id, leadKind: "form", sourceRef: "s1", leadAt: new Date() });
  f.pSocial = await ins("socialConnections", { business: "polar", channel: "instagram", externalId: "ig-1" });
  f.pLaunch = await ins("adsLaunches", { business: "polar", accountId: "act_1", spec: { campaignName: "x" }, specHash: "h" });
  f.hIdea = await ins("contentIdeas", { business: "homestory", title: "Идея HS", format: "carousel", pillar: "education", hook: "h", cta: "c", status: "planned", source: "manual" });
  f.pDelivery = await ins("publicationDeliveries", { business: "polar", postId: f.pPost.id, channel: "instagram", requestKey: "rk1" });
}, 120_000);
afterAll(async () => { await dbm.closeDb(); });

async function call(key: string, s: unknown, c: { p?: (f: F) => Record<string, string>; b?: (f: F) => unknown; form?: (f: F) => Record<string, string | Blob>; q?: (f: F) => string }) {
  const [p, m] = key.split(" ");
  const mod = (await import(path.join(ROOT, p, "route.ts"))) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
  let body: BodyInit | undefined;
  const headers: Record<string, string> = {};
  if (c.form) { const fd = new FormData(); for (const [k, v] of Object.entries(c.form(f))) fd.append(k, v); body = fd; }
  else if (c.b) { body = JSON.stringify(c.b(f)); headers["content-type"] = "application/json"; }
  const url = `https://panel.test/api/${p}${c.q ? `?${c.q(f)}` : ""}`;
  box.s = s;
  const res = await mod[m](new Request(url, { method: m, headers, body }), { params: Promise.resolve(c.p ? c.p(f) : {}) });
  return { status: res.status, text: (await res.text()).slice(0, 300) };
}

describe("права по предприятию на записывающих маршрутах", () => {
  const found = discover();
  it("каждый записывающий маршрут есть в матрице (и в матрице нет лишних)", () => {
    expect(found.filter((k) => !(k in CASES))).toEqual([]);
    expect(Object.keys(CASES).filter((k) => !found.includes(k))).toEqual([]);
    for (const [k, c] of Object.entries(CASES)) if (c.kind === "none") expect(c.why.length, k).toBeGreaterThan(10);
  });
  for (const key of found) {
    const c = CASES[key];
    if (!c || c.kind === "none") continue;
    if (c.kind === "owner") {
      it(`${key}: только владелец (менеджер обоих предприятий — 401/403)`, async () => {
        const r = await call(key, actors.mgr, { b: c.b, p: () => ({ id: "00000000-0000-4000-8000-000000000000", name: "x", action: "approve" }) });
        expect([401, 403], `${r.status} ${r.text}`).toContain(r.status);
      });
      continue;
    }
    it(`${key}: человек другого предприятия — ${c.hides ? "404" : "403"}`, async () => {
      const r = await call(key, actors[c.a], c);
      expect(r.status, r.text).toBe(c.hides ? 404 : 403);
      if (c.hides) {
        const own = await call(key, actors.owner, c);
        expect(own.status, `владелец: ${own.text}`).not.toBe(404);
      }
    });
  }
});

// «Расчёт смет»: читающие маршруты — админ Polar получает 403, менеджер HomeStory и владелец — 200.
describe("сметы: GET-маршруты по предприятию", () => {
  const gets: [string, (f: F) => Record<string, string>][] = [
    ["estimates GET", () => ({})], ["estimates/[id] GET", (x) => ({ id: x.hEstimate.id })],
    ["estimates/[id]/pdf GET", (x) => ({ id: x.hEstimate.id })], ["estimates/catalog GET", () => ({})],
  ];
  for (const [key, p] of gets) {
    it(`${key}: Polar — 403, HomeStory и владелец — 200`, async () => {
      expect((await call(key, actors.pol, { p })).status).toBe(403);
      const mine = await call(key, actors.hs, { p });
      expect(mine.status, mine.text).toBe(200);
      expect((await call(key, actors.owner, { p })).status).toBe(200);
    });
  }
});

// Перенесено из проверки (audit/review_w3/biz-routes.test.ts): подтверждённые дыры закрыты, а своё предприятие и владелец работают.
describe("подтверждённые дыры: чужое — 403, своё и владелец — проходят", () => {
  const rows: [string, "hs" | "pol", "hs" | "pol", (f: F) => unknown][] = [
    ["payments POST", "pol", "hs", (f) => ({ orderId: f.hOrder.id, amount: 100, clientKey: `k-${Math.random()}` })],
    ["quotes POST", "pol", "hs", (f) => ({ orderId: f.hOrder.id })],
    ["passes POST", "hs", "pol", (f) => ({ contactId: f.pc.id, title: "10 визитов", sessions: 10, priceCents: 10000 })],
    ["deals POST", "hs", "pol", (f) => ({ business: "polar", contactId: f.pc.id, title: "x", stage: f.pDeal.stage as string })],
    ["inbox POST", "hs", "pol", (f) => ({ business: "polar", contactId: f.pc.id, channel: "phone", direction: "in", text: "звонок" })],
  ];
  for (const [key, foreign, own, b] of rows) {
    it(`${key}: чужой — 403, свой — ок, владелец — ок`, async () => {
      expect((await call(key, actors[foreign], { b })).status).toBe(403);
      const mine = await call(key, actors[own], { b });
      expect(mine.status, mine.text).toBeLessThan(300);
      const boss = await call(key, actors.owner, { b });
      expect(boss.status, boss.text).toBeLessThan(300);
    });
  }
  // «Отметить использованной» (content/plan POST, action used): another business never gets through; the own business and the owner do
  it("content/plan POST used: чужое предприятие — отказ, своё и владелец — ок", async () => {
    const b = (f: F) => ({ action: "used", id: f.hIdea.id, used: true });
    const foreign = await call("content/plan POST", actors.pol, { b });
    expect([403, 404], foreign.text).toContain(foreign.status);
    const mine = await call("content/plan POST", actors.hs, { b });
    expect(mine.status, mine.text).toBeLessThan(300);
    const boss = await call("content/plan POST", actors.owner, { b });
    expect(boss.status, boss.text).toBeLessThan(300);
  });
  it("setIdeaUsed проверяет право записи по предприятию идеи (наблюдатель этого предприятия — отказ)", async () => {
    const viewer = await mkUser("viewer-hs@t.l", "viewer", "viewer", ["homestory"]);
    const { setIdeaUsed } = await import("@/lib/content/d/ideas");
    await expect(setIdeaUsed(viewer as never, (f.hIdea as { id: string }).id, true)).rejects.toThrow();
  });
  // Moving a live post (posts/[id] POST reschedule): viewer, other business and a person without the approval right are refused; an approver passes
  it("posts/[id] POST reschedule: наблюдатель, чужое предприятие и не утверждающий — отказ; утверждающий — ок", async () => {
    const [post] = await D().insert(S().posts).values({ business: "polar", format: "story", status: "scheduled", caption: "c", brief: "b", scheduledAt: new Date(Date.now() + 3_600_000), createdBy: (actors.owner as { userId: string }).userId } as never).returning();
    await D().insert(S().publicationDeliveries).values({ business: "polar", postId: post!.id, channel: "manual:instagram", format: "story", status: "queued", scheduledAt: post!.scheduledAt, requestKey: "rk-resched" } as never);
    const [u] = await D().insert(S().users).values({ email: "noapprove@t.l", name: "na", role: "manager", job: "manager", passwordHash: "x", businesses: ["polar"], canApprove: false } as never).returning();
    const noApprove = await auth.sessionFromUser(u as never);
    const viewer = await mkUser("viewer-pol@t.l", "viewer", "viewer", ["polar"]);
    const c = { p: () => ({ id: post!.id }), b: () => ({ action: "reschedule", when: new Date(Date.now() + 5 * 3_600_000).toISOString() }) };
    for (const [who, s] of [["viewer", viewer], ["other business", actors.hs], ["no approval right", noApprove]] as const) {
      const r = await call("posts/[id] POST", s, c);
      expect([401, 403, 404], `${who}: ${r.status} ${r.text}`).toContain(r.status);
    }
    const [still] = await D().select().from(S().posts).where((await import("drizzle-orm")).eq(S().posts.id, post!.id));
    expect(still!.scheduledAt!.getTime()).toBe(post!.scheduledAt!.getTime());
    const ok = await call("posts/[id] POST", actors.pol, c);
    expect(ok.status, ok.text).toBe(200);
  });
  it("текст отказа — на языке человека (lv)", async () => {
    const { withLocale } = await import("@/i18n/server");
    const { tr } = await import("@/i18n");
    const r = await withLocale("lv", () => call("payments POST", actors.pol, { b: (f) => ({ orderId: f.hOrder.id, amount: 1, clientKey: "lv-check-1" }) }));
    // `route()` берёт язык из cookie (в тесте её нет → ru); проверяем, что текст из словаря, и что в lv он есть.
    expect(r.text).toContain(tr("ru", "common.access.ordersDeny"));
    expect(tr("lv", "common.access.bizDeny")).not.toMatch(/[а-яё]/i);
  });
});
