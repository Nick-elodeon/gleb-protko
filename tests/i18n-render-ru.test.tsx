/**
 * П10 (волна 2): при языке ru ни один экран не меняется после выноса строк в словари (03-spec §9).
 * Тест рисует экранные части с фиксированными данными и сверяет с файлом `__golden__/i18n-ru.txt`, снятым ДО выноса строк.
 * Файл правится только осознанно: изменился текст на экране — это изменение интерфейса, а не рефакторинг.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { OwnerToday, FeedEmpty, type OwnerTodayProps } from "@/components/today/owner-today";
import { lineModel } from "@/lib/today/line";
import { setupRows, setupDone } from "@/lib/today/setup";
import { burning } from "@/lib/today/burning";
import { SetupBlock } from "@/components/today/setup-block";
import { MyDayView } from "@/components/today/my-day";
import { AdminView } from "@/components/today/admin-view";
import { CloseDayScreen, type PlanDTO } from "@/components/today/close-day";
import { TRIP_BUTTON } from "@/lib/today/staff";
import { DecisionCard, EXEC_VIEW, RISK_VIEW, REJECT_REASONS, cardActions, sourceLabel, RevisionBlock, RuleOffer } from "@/components/ui/decision-card";
import { verbsFor } from "@/lib/approvals/verbs";
import { KIND_TEXT } from "@/lib/approvals/kind-text";
import { RISK_WORD, leftLabel, resultLine, viaWord } from "@/components/approvals/format";
import { FailureRow } from "@/components/approvals/failures";
import { ApprovalCard } from "@/components/approvals/approval-card";
import { JournalTab, AutoTab, LessonsTab, LimitsTab } from "@/components/autopilot/ai-tabs";
import { AutoBadge } from "@/components/autopilot/auto-badge";
import { AiStatus, aiStatusView } from "@/components/shell/ai-status";
import { IntegrationBanner, bannerText } from "@/components/shell/integration-banner";
import { issuesFrom } from "@/components/shell/issues";
import { stopText } from "@/components/shell/stop-store";
import { STOP_DIALOG } from "@/components/shell/stop-all-button";
import { ErrorView, ERROR_COPY, NOT_FOUND_COPY } from "@/components/shell/error-view";
import { NAV_GROUPS, SETTINGS_NAV, BOTTOM_BAR, barV2 } from "@/components/nav-config";
import { Sidebar, SidebarV2, MobileNav, MobileNavV2, TopBar, BADGE_LABEL } from "@/components/nav";
import type { DecisionCardModel } from "@/lib/contracts";
import type { FeedCard } from "@/lib/decisions/today-feed";
import type { OwnerLine as OwnerLineData, Num } from "@/lib/numbers";
import { readFileSync, writeFileSync } from "node:fs";
import { withLocale } from "@/i18n/server";

const NOW = new Date("2026-11-20T08:00:00Z");
const per = { from: "2026-11-01", to: "2026-11-20", label: "1–20 ноября" };
const n = (value: number | null, unit: Num["unit"], source: string, extra: Partial<Num> = {}): Num => ({ value, unit, period: per, source, scope: "polar+homestory", ...extra });
const data = (over: Partial<OwnerLineData> = {}): OwnerLineData => ({
  received: { ...n(141_500, "eur", "платежи в журнале, с PVN"), parts: [] },
  altegioEstimate: n(91_500, "eur", "оценка"),
  owed: { ...n(218_000, "eur", "заказы HomeStory: остаток к оплате"), parts: [], lateCents: 102_000, orders: 4 },
  leads: { ...n(5, "count", "новые клиенты в CRM"), unanswered: 2 },
  ads: { spend: { ...n(292_500, "eur", "кабинеты Meta и Google, без НДС", { asOf: "2026-11-17" }), parts: [n(0, "eur", "m"), n(0, "eur", "g")] as never }, leads: n(2, "count", "сделки в CRM с меткой рекламы"), cost: n(null, "eur", "расход ÷ заявки", { reason: "мало заявок (2): цену покажем от 5" }) },
  ranges: { money: { from: "2026-11-01", to: "2026-11-20", label: "1–20 ноября" } as never, ads: { from: "2026-11-01", to: "2026-11-19", label: "1–19 ноября" } as never },
  ...over,
});
const model = (id: string, over: Partial<DecisionCardModel> = {}): DecisionCardModel => ({
  id, kind: "post.publish", type: "yesno", business: "homestory", topic: "Контент", source: { kind: "ai" }, title: `Опубликовать «Кухня ${id}» в Instagram`,
  preview: { imageUrls: ["/api/files/a.jpg"], text: "Подпись поста", caption: "Формат: carousel · Язык: LV" },
  effect: "Пост выйдет в Instagram завтра 12:00.", undo: "Отменить можно до 11:59.", risk: "warn", deadlineLabel: "ответ до завтра 18:00", yesLabel: "Опубликовать в Instagram завтра 12:00", ...over,
});
const card = (id: string): FeedCard => ({ approvalId: id, chip: "content", entityHref: null, learns: id === "1", revisable: id === "2", model: model(id) });
const feed = (cards: FeedCard[]) => ({
  cards, counts: { all: cards.length, money: 0, clients: 0, content: cards.length, ads: 0, other: 0 }, blocked: [], safe: [{ id: "9", title: "План" }, { id: "8", title: "Урок" }], dropped: 0,
  caps: { adsWrite: false, messageChannel: false, instagram: { polar: false, homestory: true } },
});
const props = (over: Partial<OwnerTodayProps> = {}): OwnerTodayProps => ({
  line: lineModel(data(), NOW), feed: feed([1, 2, 3, 4, 5, 6, 7].map((i) => card(String(i)))) as never,
  setup: null, canBatch: true, burn: [{ key: "x", text: "Просрочено 3 задачи", href: "/tasks" }], agenda: [], aiDay: { made: 6, waiting: 1, cancelled: 0, expired: 1 },
  checked: { lastAt: new Date("2026-11-20T05:30:00Z"), rules: [{ key: "ads_check", title: "Проверка", n: 1 }] }, ai: { kind: "ok" }, now: NOW, ...over,
});
const R = (el: React.ReactElement) => renderToStaticMarkup(el);
const J = (v: unknown) => JSON.stringify(v, null, 1);

const approval = (over: Record<string, unknown> = {}) => ({
  id: "ap1", kind: "post.publish", kindLabel: "Пост", group: "Контент", primary: "Опубликовать", title: "Опубликовать пост «Лето»", summary: "Пост выйдет завтра", why: "План на неделю",
  business: "homestory", risk: "medium", status: "pending", reversible: true, amountCents: 230000, checks: [{ ok: true, text: "Файлы готовы" }, { ok: false, text: "Нет подписи" }],
  preview: { text: "Текст", imageUrls: [] }, payload: {}, editable: [], entity: { type: "post", id: "p1", label: "Пост", href: "/content/posts/p1" },
  requestedBy: "u1", requestedByName: "Анна", assigneeName: "Глеб", createdAt: "2026-11-20T06:00:00Z", expiresAt: "2026-11-21T06:00:00Z", snoozedUntil: null, undoUntil: null, batchKey: null,
  decidedAt: null, decidedByName: null, decidedVia: null, comment: null, rejectReason: null, closedReason: null, executedAt: null, execError: null,
  stale: false, green: false, notGreenReason: "Публикации идут по одной", canDecide: true, mine: false, effect: "external", source: { kind: "ai", name: null }, exec: null, shadow: false, proposalId: null, ...over,
}) as never;

function dump(): string {
  const out: string[] = [];
  const sec = (name: string, v: string) => out.push(`### ${name}\n${v}`);
  sec("consts", J({ EXEC_VIEW, RISK_VIEW, REJECT_REASONS, RISK_WORD, KIND_TEXT, TRIP_BUTTON, STOP_DIALOG, ERROR_COPY, NOT_FOUND_COPY, BADGE_LABEL, NAV_GROUPS, SETTINGS_NAV, BOTTOM_BAR }));
  sec("barV2", J(["owner", "admin", "manager", "master", "smm", "viewer"].map((b) => barV2(b as never, ["today", "decisions", "inbox", "tasks", "clients", "orders", "bookings", "money", "marketing", "lab", "autopilot", "settings", "ai", "content", "ads"] as never, "all"))));
  const ctxs = [{}, { instagram: false }, { instagram: true, slotLabel: "завтра 12:00", cancelUntil: "11:59" }, { adsWrite: true, name: "Сауна", amount: "2 300 €", recipients: 5, count: 3 }, { adsWrite: false, cabinet: "google" as const, name: "Сауна" }, { messageChannel: true, to: "Анне" }, { messageChannel: false, to: "Анне", decision: "scale" }, { decision: "iterate" }, { decision: "kill" }];
  const kinds = [...new Set([...Object.keys(KIND_TEXT), "post.publish", "ads.pause", "ads.budget", "lab.decision", "quote.send", "message.reply", "broadcast.send", "month.close", "content.plan", "rule.level_change", "unknown.kind"])];
  sec("verbs", J(kinds.map((k) => ({ k, v: ctxs.map((c) => verbsFor(k, c)) }))));
  sec("line", J(lineModel(data(), NOW)));
  sec("line2", J(lineModel(data({ leads: { ...n(1, "count", "x"), unanswered: 0 }, owed: { ...n(0, "eur", "o"), parts: [], lateCents: 0, orders: 0 } as never }), NOW)));
  const f = (b: boolean) => ({ ai: b, telegram: b, twofa: b, instagram: b, metaActive: b, metaWrite: b, googleApi: b, googleData: b, altegio: b, email: b });
  sec("setup", J([setupRows(f(false)), setupRows(f(true)), setupRows({ ...f(true), metaWrite: false, googleData: false }), setupDone(setupRows(f(true)))]));
  sec("burning", J([burning({ overdueTasks: 0, stuckOrders: 0, lateReplies: 0 }), burning({ overdueTasks: 1, stuckOrders: 1, lateReplies: 1 }), burning({ overdueTasks: 3, stuckOrders: 2, lateReplies: 5 }), burning({ overdueTasks: 11, stuckOrders: 21, lateReplies: 24 })]));
  sec("setupBlock", R(<SetupBlock rows={setupRows(f(false))} done={0} />) + R(<SetupBlock rows={setupRows({ ...f(true), instagram: false })} done={7} />));
  for (const [i, p] of [props(), props({ ai: { kind: "paused", since: "2026-11-20T07:00:00Z" } }), props({ setup: setupRows(f(false)), burn: [], aiDay: { made: 0, waiting: 0, cancelled: 0, expired: 0 } }), props({ feed: feed([]) as never, canBatch: false })].entries()) sec(`ownerToday${i}`, R(<OwnerToday {...p} />));
  const emptyFeed = feed([]) as never;
  for (const ai of [{ kind: "ok" }, { kind: "paused", since: "2026-11-20T07:00:00Z" }, { kind: "paused" }, { kind: "exhausted", limit: "60 €" }, { kind: "off" }] as const) for (const lastAt of [null, new Date("2026-11-20T05:30:00Z")]) {
    sec(`feedEmpty ${ai.kind}`, R(<>{FeedEmpty({ ai, checked: { lastAt, rules: lastAt ? [{ key: "a", title: "Проверка рекламы", n: 2 }, { key: "b", title: "Ответы", n: 1 }] : [] }, feed: emptyFeed, now: NOW })}</>));
  }
  const states = [undefined, "undo_window", "scheduled", "needs_manual", "done", "done_irreversible", "failed", "cancelled", "rejected", "expired", "stale"] as const;
  for (const st of states) for (const type of ["yesno", "manual"] as const) {
    const m = model("c", { type, ...(st ? { exec: { state: st, text: "Статус" } } : {}), altLabel: "Другой формат", canRollback: true, openHref: "/x", manualPrimary: type === "manual" ? { label: "Открыть", href: "/y" } : undefined } as never);
    sec(`card ${type} ${st}`, J(cardActions(m)) + R(<DecisionCard model={m} />));
  }
  sec("card extras", [model("r", { revision: { n: 2, was: { title: "Старый", text: "Холодная вода" }, now: { title: "Новый", text: "Холод бодрит" }, comment: "Без страшилок", changes: "Убрали «страшно»" } } as never), model("q", { ruleOffer: { lessonId: "l", text: "Не называть цены" }, source: { kind: "rule" } } as never), model("h", { source: { kind: "human", name: "Анна" }, risk: "bad", amount: "2 300 €" } as never)].map((m) => R(<DecisionCard model={m} />)).join("\n") + R(<RuleOffer text="Правило" onAnswer={() => {}} />) + J([sourceLabel({ kind: "ai" }), sourceLabel({ kind: "rule" }), sourceLabel({ kind: "human", name: "Анна" }), sourceLabel({ kind: "human", name: undefined } as never)]));
  sec("approvalsFmt", J([leftLabel(null), leftLabel("2026-11-21T06:00:00Z", NOW.getTime()), leftLabel("2026-11-20T08:30:00Z", NOW.getTime()), leftLabel("2026-11-20T07:00:00Z", NOW.getTime()), viaWord("telegram"), viaWord(null), resultLine({ status: "approved", decidedByName: "Глеб", decidedVia: "telegram", decidedAt: "2026-11-20T07:00:00Z", closedReason: null, rejectReason: null } as never), resultLine({ status: "rejected", decidedByName: "Глеб", decidedVia: null, decidedAt: "2026-11-20T07:00:00Z", closedReason: null, rejectReason: "Не сейчас" } as never), resultLine({ status: "expired", decidedByName: null, decidedVia: null, decidedAt: null, closedReason: "Истёк срок" } as never)]));
  sec("approvalCard", [approval(), approval({ status: "approved", decidedByName: "Глеб", decidedAt: "2026-11-20T07:00:00Z" }), approval({ stale: true }), approval({ mine: true, canDecide: false }), approval({ risk: "high", reversible: false, amountCents: null, green: true })].map((a) => R(<ApprovalCard a={a} onDone={() => {}} owner />) + R(<ApprovalCard a={a} onDone={() => {}} big />)).join("\n"));
  sec("failure", R(<FailureRow it={{ id: "failure:1", title: "Не ушло сообщение", body: "Нет номера", at: "2026-11-20T06:00:00Z", href: "/inbox", retry: true, source: "outbox" }} />) + R(<FailureRow it={{ id: "failure:2", title: "Сбой", body: "", at: "2026-11-20T06:00:00Z", href: "/x", retry: false, source: "rule" }} />));
  const u = (o: Record<string, unknown>) => ({ id: "u1", at: "2026-11-20T06:00:00Z", source: "ai", actor: null, title: "Сделан пост", exec: null, note: null, href: "/x", undo: null, ...o }) as never;
  sec("journalTab", R(<JournalTab rows={[u({}), u({ id: "u2", source: "rule", exec: { state: "done", text: "Сделано" }, note: "Заметка" }), u({ id: "u3", source: "human", actor: "Глеб", undo: { runId: "r1" }, exec: { state: "undo_window", text: "Скоро" } })]} shadow="Совпало 80 %" />) + R(<JournalTab rows={[]} />));
  const dto = { preset: "normal", presets: [{ key: "careful", title: "Осторожно", does: ["Только советует"], tip: "Подсказка" }, { key: "normal", title: "Обычно", does: ["Делает безопасное"], tip: "Подсказка 2" }, { key: "bold", title: "Смело", does: ["Делает сам"], tip: "Подсказка 3" }], limits: [{ label: "Сообщения", value: "до 5 в день" }], autonomyOn: false, shadow: { line: "Совпало 80 %", items: [{ id: "s1", title: "Пост", business: "polar", at: "2026-11-20T06:00:00Z", matched: true }, { id: "s2", title: "Реклама", business: null, at: "2026-11-20T06:00:00Z", matched: false }, { id: "s3", title: "Ответ", business: "homestory", at: "2026-11-20T06:00:00Z", matched: null }] }, isOwner: true };
  sec("autoTab", R(<AutoTab processes={[{ key: "p1", title: "Напоминания", levelWord: "Сам", group: "Клиенты" }]} d={dto as never} />) + R(<AutoTab processes={[]} d={{ ...dto, isOwner: false, autonomyOn: true, shadow: { line: null, items: [] } } as never} />));
  const les = (o: Record<string, unknown>) => ({ id: "l1", rule: "Не называть цены", business: "polar", status: "active", ownerDirect: true, hard: false, usedBy: ["Контент"], createdAt: "2026-11-19T06:00:00Z", hits: 3, ...o });
  sec("lessonsTab", R(<LessonsTab lessons={[les({}), les({ id: "l2", status: "archived", hard: true, usedBy: [], business: null }), les({ id: "l3", ownerDirect: false, hits: 0 })] as never} isOwner />) + R(<LessonsTab lessons={[]} isOwner={false} />));
  const lim = { stop: { active: false, since: null, byName: null, reason: null }, ai: { state: "ok", stateText: "Работает", spentText: "12 €", limitText: "60 €", usedPercent: 20 }, agents: [{ key: "a", title: "Контент", spentText: "5 €", limitText: "10 €", warn: true, exhausted: false }, { key: "b", title: "Реклама", spentText: "3 €", limitText: null, warn: false, exhausted: true }], isOwner: true, needs2fa: false };
  sec("limitsTab", R(<LimitsTab d={lim} />) + R(<LimitsTab d={{ ...lim, stop: { active: true, since: "2026-11-20T06:00:00Z", byName: "Глеб", reason: "Проверка" }, isOwner: false, needs2fa: true }} />));
  sec("autoBadge", R(<AutoBadge />) + R(<AutoBadge title="Свой" />));
  const aiModels = [{ state: "ok" }, { state: "off" }, { state: "paused", since: "2026-11-20T06:00:00Z" }, { state: "exhausted", limit: "60 €" }, { state: "limit", spent: "50 €", limit: "60 €" }, { state: "waiting", waiting: 3 }, { state: "ok", waiting: 1, made: 4 }];
  sec("aiStatus", J(aiModels.map((m) => { try { return aiStatusView(m as never); } catch (e) { return String(e); } })) + aiModels.map((m) => { try { return R(<AiStatus model={m as never} />); } catch (e) { return String(e); } }).join("\n"));
  const cred = (o: Record<string, unknown>) => ({ provider: "meta", status: "active", health: "ok", checkedAt: NOW, expiresAt: null, updatedAt: NOW, ...o });
  const iss = issuesFrom([cred({ health: "broken" }), cred({ provider: "google", expiresAt: new Date("2026-11-21T00:00:00Z") }), cred({ provider: "telegram", checkedAt: new Date("2026-11-10T00:00:00Z") })] as never, [{ channel: "instagram", health: "broken", tokenExpiresAt: null, checkedAt: NOW, updatedAt: NOW }, { channel: "facebook", health: "ok", tokenExpiresAt: new Date("2026-11-22T00:00:00Z"), checkedAt: NOW, updatedAt: NOW }] as never, NOW, [{ platform: "meta", syncEnabled: true, lastOkAt: new Date("2026-11-10T00:00:00Z") }] as never);
  sec("issues", J(iss) + bannerText(iss) + R(<IntegrationBanner issues={iss} />) + R(<IntegrationBanner issues={iss.slice(0, 1)} />) + bannerText(iss.slice(0, 1)));
  sec("stopText", J([stopText(null), stopText({ active: false, since: null, by: null }), stopText({ active: true, since: "2026-11-20T06:00:00Z", by: { name: "Глеб" } }), stopText({ active: true, since: null, by: null })]));
  sec("errorView", R(<ErrorView error={Object.assign(new Error("x"), { digest: "abc" })} reset={() => {}} />) + R(<ErrorView error={new Error("y")} reset={() => {}} />));
  const counts = { inbox: 3, tasks: 2, overdue: 1, approvals: 4, orders: 2, outbox: 1, decisions: 5 };
  const all = ["today", "decisions", "inbox", "tasks", "clients", "orders", "bookings", "money", "marketing", "lab", "autopilot", "settings", "ai", "content", "ads"] as never;
  sec("nav", [(["all", "polar", "homestory"] as const).map((s) => R(<Sidebar scope={s} counts={counts} user="Глеб" allowed={all} />) + R(<SidebarV2 scope={s} counts={counts} user="Глеб" allowed={all} role="owner" />) + R(<MobileNav counts={counts} scope={s} allowed={all} bar="owner" />) + R(<MobileNavV2 counts={counts} scope={s} allowed={all} role="owner" />) + R(<TopBar scope={s} />) + R(<TopBar scope={s} v2={{ allowed: all, user: "Глеб", ai: { state: "ok" } as never, showStop: true, plusInBar: false }} />)).join("\n"),
    (["manager", "master", "smm", "viewer"] as const).map((b) => R(<SidebarV2 scope="all" counts={counts} user="Анна" allowed={["today", "inbox", "tasks"] as never} role={b} />) + R(<MobileNavV2 counts={counts} scope="polar" allowed={["today", "inbox", "tasks"] as never} role={b} />)).join("\n")].join("\n"));
  const plan: PlanDTO = { day: "2026-11-20", business: "polar", alreadyClosed: null, visits: [{ id: "v1", time: "2026-11-20T07:00:00Z", name: "Анна", service: "Сауна", proposed: "attend", reason: "оплачено", expectCents: 3000, paidCents: 3000, pass: false }, { id: "v2", time: "2026-11-20T09:00:00Z", name: "Иван", service: "Купель", proposed: "no_show", reason: "не пришёл", expectCents: 2000, paidCents: 0, pass: true }], cashExpectedCents: 5000, tasks: [{ id: "t1", title: "Позвонить", dueAt: "2026-11-19T09:00:00Z", overdue: true, own: true }], outbox: [{ id: "o1", title: "Напоминание", own: true }], tomorrow: { bookings: 4, free: [{ resource: "Сауна", from: "10:00", to: "12:00" }] }, hs: { stageNoMessage: [{ orderId: "o", number: 12, name: "Кухня", stage: "Монтаж" }], draftQuotes: [{ id: "q", number: "KP-5" }], installNoPhoto: [{ taskId: "t", title: "Монтаж" }] } };
  sec("closeDay", R(<CloseDayScreen plan={plan} />) + R(<CloseDayScreen plan={{ ...plan, alreadyClosed: { taskId: "z" }, visits: [], tasks: [], outbox: [], tomorrow: { bookings: 0, free: [] }, hs: { stageNoMessage: [], draftQuotes: [], installNoPhoto: [] } }} />));
  const trip = (state: string) => ({ taskId: "tk", title: "Замер", at: NOW, kind: "measure", state, address: "Рига", contactName: "Анна", phone: "+371", orderId: "o", checklist: { done: 1, total: 3 }, photosMissing: ["фото"] });
  sec("myDay", R(<MyDayView day={{ trips: [trip("planned"), trip("left"), trip("arrived")], tasks: [{ id: "t", title: "Позвонить", dueAt: NOW, overdue: true }, { id: "t2", title: "Заказать", dueAt: null, overdue: false }], mentions: 2, closeDayFrom: "17:30", canCloseDay: true } as never} closeHref="/day" />) + R(<MyDayView day={{ trips: [], tasks: [], mentions: 0, closeDayFrom: "17:30", canCloseDay: false } as never} closeHref={null} />));
  const row = (o: Record<string, unknown>) => ({ id: "b1", startsAt: new Date("2026-11-20T09:00:00Z"), endsAt: new Date("2026-11-20T10:00:00Z"), status: "booked", resourceKey: "sauna", contactName: "Анна", serviceName: "Сауна", ...o });
  const adm = { day: "2026-11-20", now: NOW, resources: [{ key: "sauna", name: "Сауна", capacity: 4, busy: 2, nextInMin: 30 }, { key: "cold", name: "Купель", capacity: 2, busy: 0, nextInMin: null }], nextSessionInMin: 30, rows: [row({}), row({ id: "b2", status: "attended" })], needNow: [{ kind: "unmarked", bookingId: "b1", title: "Анна", text: "Отметьте приход" }, { kind: "pass_ending", bookingId: "b2", title: "Иван", text: "Абонемент кончается" }], shift: { open: { id: "s", done: false }, close: { id: "c", done: false, checklist: { done: 1, total: 4 } } }, outboxOpen: 2, cfg: { resources: [] } };
  try { sec("adminView", R(<AdminView day={adm as never} endingPasses={2} firstName="Анна" />) + R(<AdminView day={{ ...adm, needNow: [], rows: [], shift: { open: null, close: null }, outboxOpen: 0, nextSessionInMin: null } as never} endingPasses={0} firstName="Анна" />)); } catch (e) { sec("adminView", "ERR " + String((e as Error).message).slice(0, 80)); }
  return out.join("\n\n");
}

describe("ru-экраны не изменились после выноса строк", () => {
  // карточка считает «осталось N ч» от Date.now: часы фиксируем, иначе снимок плывёт со временем
  beforeAll(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-20T20:00:00Z")); });
  afterAll(() => { vi.useRealTimers(); });
  it("снимок всех частей совпадает с золотым файлом", () => {
    const got = dump();
    const file = new URL("./__golden__/i18n-ru.txt", import.meta.url);
    if (process.env.UPDATE_GOLDEN === "1") writeFileSync(file, got);
    const want = readFileSync(file, "utf8");
    expect(got).toBe(want);
  });

  it("в lv те же экраны рисуются целиком: есть латышский текст там, где перевод есть, ключи наружу не торчат, пустых мест нет", () => {
    const lv = withLocale("lv", dump);
    expect(lv).toContain("Apstiprināt visu bez riska (2)");
    expect(lv).toContain("Gaida jūs");
    expect(lv).toContain("Šodien");
    expect(lv).not.toMatch(/(?<![\w/.-])(today|decisions|common|nav|shell|autopilot)\.[a-zA-Z]+\.[a-zA-Z0-9]{3,}(?![\w-])/);
    expect(lv).not.toContain(">undefined<");
    // «ИИ» в меню — «MI» (глоссарий), а там, где перевода ещё нет, остаётся русский текст (фолбэк), а не пустота
    expect(lv).toContain("Ko izdarīja MI");
    expect(lv.length).toBeGreaterThan(300_000);
  });
});
