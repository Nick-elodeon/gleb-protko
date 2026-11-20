/**
 * LV-волна 1 (03-spec §9): «Клиенты/переписка, заказы, задачи, записи» — при языке ru экраны не меняются после выноса строк в словари.
 * Снимок снят ДО выноса (`__golden__/i18n-ru-lv1.txt`). Рисуется стартовое состояние (закрытые окна), плюс чистые функции и константы с текстами.
 * Файл правится только осознанно: изменился текст на экране — это изменение интерфейса, а не рефакторинг.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, writeFileSync } from "node:fs";
import type { ReactElement } from "react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/tasks", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

import { withLocale } from "@/i18n/server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyC = (p: any) => ReactElement;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const NOW = new Date("2026-11-20T08:00:00Z");
const R = (e: ReactElement) => { try { return renderToStaticMarkup(e); } catch (err) { return "ERR " + String((err as Error).message).slice(0, 120); } };
/** Константа или функция, которая её отдаёт (подписи зависят от языка запроса). */
const val = (v: unknown) => (typeof v === "function" ? (v as () => unknown)() : v);
const J = (v: unknown) => JSON.stringify(v, null, 1);

async function dump(): Promise<string> {
  const out: string[] = [];
  const sec = (name: string, body: string) => out.push(`=== ${name}\n${body}`);
  const imp = async <T,>(p: string): Promise<T | null> => { try { return (await import(/* @vite-ignore */ p)) as T; } catch (e) { sec(`import ${p}`, "ERR " + String((e as Error).message).slice(0, 100)); return null; } };

  const due = await imp<typeof import("@/components/tasks/due")>("@/components/tasks/due");
  if (due) {
    const base = new Date("2026-11-20T10:00:00Z");
    const isos = [null, "2026-11-18T09:00:00Z", "2026-11-19T09:00:00Z", "2026-11-20T06:30:00Z", "2026-11-20T15:00:00Z", "2026-11-21T09:00:00Z", "2026-11-24T09:00:00Z", "2026-12-24T09:00:00Z", "2027-01-24T09:00:00Z"];
    sec("tasks/due", J({ groups: due.DUE_GROUPS, texts: isos.map((i) => due.dueText(i, base)), g: isos.map((i) => due.dueGroup(i, base)) }));
  }
  const types = await imp<typeof import("@/components/tasks/types")>("@/components/tasks/types");
  if (types) sec("tasks/types", J({ s: types.STATUS_OPTIONS, p: types.PRIORITY_OPTIONS, l: ["todo", "done", "x"].map(types.statusLabel) }));
  const pay = await imp<typeof import("@/components/orders/pay-sheet")>("@/components/orders/pay-sheet");
  if (pay) sec("orders/pay-sheet", J({ m: val(pay.PAY_METHODS), k: val(pay.PAY_KINDS) }) + R(<pay.PayButton orderId="o1" totalCents={120000} paidCents={30000} prepayCents={50000} prepaidCents={30000} />) + R(<pay.PayButton orderId="o1" totalCents={120000} paidCents={120000} />));
  const rules = await imp<Record<string, unknown>>("@/components/orders/measure-rules");
  if (rules) sec("orders/measure-rules", J(Object.fromEntries(Object.entries(rules).filter(([, v]) => typeof v !== "function"))) + J(typeof rules.rangeIssues === "function" ? (rules.rangeIssues as (x: unknown) => unknown)([{ room: "Кухня", windows: 1, kind: "Штора", width: 1, height: 1 }, { room: "", windows: 0, kind: "", width: 9999, height: 9999 }]) : null));
  const next = await imp<Record<string, unknown>>("@/components/crm/contact-next-step");
  if (next) sec("crm/contact-next-step", J(Object.fromEntries(Object.entries(next).filter(([, v]) => typeof v !== "function"))));
  const tl = await imp<typeof import("@/components/tasks/task-list")>("@/components/tasks/task-list");
  if (tl) {
    const row = (n: number, o: Record<string, unknown> = {}) => ({ id: `t${n}`, number: n, title: `Задача ${n}`, status: "todo", priority: "normal", business: "polar", dueAt: "2026-11-19T09:00:00Z", assigneeId: "u1", assigneeName: "Анна", createdBy: "u2", kind: "task", labels: ["срочно"], comments: 2, files: 1, checkDone: 1, checkTotal: 3, subtasks: 1, parentId: null, needsReview: false, reviewState: null, refKey: null, contactName: "Иван", orderNumber: 12, ...o });
    const rows = [row(1), row(2, { status: "in_progress", priority: "high", dueAt: null }), row(3, { status: "done", needsReview: true, reviewState: "pending" })];
    const people = [{ id: "u1", name: "Анна", job: "Администратор" }, { id: "u2", name: "Глеб", job: "Владелец" }];
    for (const mode of ["list", "board", "people"] as const) for (const view of ["mine", "all"] as const)
      sec(`tasks/task-list ${mode} ${view}`, R(<tl.TaskList rows={rows as never} total={3} people={people} meId="u1" view={view as never} mode={mode} isManager={true} showBizRail={true} labels={["срочно"]} />));
    sec("tasks/task-list empty", R(<tl.TaskList rows={[]} total={0} people={people} meId="u1" view={"mine" as never} mode="list" isManager={false} showBizRail={false} labels={[]} />));
  }
  const ck = await imp<typeof import("@/components/tasks/checklist")>("@/components/tasks/checklist");
  if (ck) { const items = [{ id: "c1", text: "Пункт", done: true, valueType: "check", required: true }, { id: "c2", text: "Число", done: false, valueType: "number", required: false, min: 1, max: 5 }, { id: "c3", text: "Фото", done: false, valueType: "photo", required: true }]; sec("tasks/checklist", R(<ck.Checklist taskId="t1" items={items as never} people={[]} canWrite={true} onChanged={() => {}} />) + R(<ck.Checklist taskId="t1" items={[]} people={[]} canWrite={false} onChanged={() => {}} />)); }
  const tc = await imp<typeof import("@/components/tasks/task-card")>("@/components/tasks/task-card");
  if (tc) {
    const task = { id: "t1", number: 7, title: "Замер", description: "Описание", status: "todo", priority: "high", business: "homestory", dueAt: "2026-11-19T09:00:00Z", remindAt: null, assigneeId: "u1", createdBy: "u2", createdAt: "2026-11-18T09:00:00Z", labels: ["срочно"], needsReview: true, reviewState: "pending", blockedReason: null, kind: "task", draft: null, channel: null, contactId: "c1", parentId: null, templateKey: null };
    const data = { task, checklist: [{ id: "c1", text: "Пункт", done: false, valueType: "check", required: true }], subtasks: [{ id: "s1", number: 8, title: "Подзадача", status: "todo", assigneeId: "u1", dueAt: null }], parent: { id: "p", number: 3, title: "Родитель" }, links: [{ type: "order", id: "o", label: "Заказ 12", href: "/orders/o" }], watchers: ["u1"], source: { kind: "manual", text: "Создал Глеб" }, outbox: { name: "Иван", phone: "+371", email: null }, canWrite: true, isReviewer: true } as never;
    const data2 = { ...(data as object), task: { ...task, status: "done", draft: "Черновик", kind: "outbox", channel: "whatsapp", blockedReason: "ждём ткань" }, canWrite: false, isReviewer: false, parent: null, subtasks: [], links: [], outbox: null } as never;
    sec("tasks/task-card", R(<tc.TaskCardBody data={data} people={[{ id: "u1", name: "Анна", job: "Админ" }]} reload={() => {}} isManager={true} />) + R(<tc.TaskCardBody data={data2} people={[]} reload={() => {}} page />));
  }
  const nt = await imp<{ NewTask?: AnyC; default?: never }>("@/components/tasks/new-task");
  if (nt?.NewTask) { const NT = nt.NewTask as unknown as AnyC; sec("tasks/new-task", R(<NT {...({ people: [{ id: "u1", name: "Анна", job: "Админ" }], meId: "u1" } as Any)} />)); }
  const dp = await imp<typeof import("@/components/crm/deal-card")>("@/components/crm/deal-card");
  if (dp) sec("crm/deal-card", R(<dp.DealProps id="d1" title="Кухня" valueCents={120000} expectedAt="2026-11-25T09:00:00Z" source="Instagram" owner="Анна" ownerId="u1" people={[{ value: "u1", label: "Анна" }]} stage="Новая" canEdit={true} />) + R(<dp.DealProps id="d1" title="Кухня" valueCents={0} expectedAt={null} source={null} owner={null} ownerId={null} people={[]} stage="Новая" canEdit={false} />));
  const bd = await imp<typeof import("@/components/crm/board")>("@/components/crm/board");
  if (bd) sec("crm/board", R(<bd.Board columns={[{ key: "new", label: "Новые" }, { key: "won", label: "Выиграны" }]} cards={[{ id: "1", title: "Кухня", sub: "Анна", value: 120000, days: 12, late: true, stage: "new", href: "/crm/deals/1", flag: "горит", biz: "homestory" }, { id: "2", title: "Купель", sub: "Иван", value: 0, days: 0, late: false, stage: "won", href: "/crm/deals/2", biz: "polar" }]} moveBase="/api/deals" />));
  const un = await imp<typeof import("@/components/crm/understanding")>("@/components/crm/understanding");
  if (un) sec("crm/understanding", R(<un.Understanding contactId="c1" chips={[{ id: "a", field: "tone", value: "тёплый", quote: "спасибо", runId: "r" }, { id: "b", field: "best_time", value: "вечер", quote: "после шести", runId: "r" }]} canEdit={true} />) + R(<un.Understanding contactId="c1" chips={[]} canEdit={false} />));
  const ml = await imp<typeof import("@/components/crm/my-leads-today")>("@/components/crm/my-leads-today");
  if (ml) {
    const it = (n: number, o: Record<string, unknown> = {}) => ({ contactId: `c${n}`, conversationId: n % 2 ? `v${n}` : null, name: n === 3 ? "" : `Клиент ${n}`, channel: n === 1 ? "instagram" : null, preview: n === 1 ? "Здравствуйте" : "", since: NOW, waiting: n === 1, isNew: n === 2, ...o });
    sec("crm/my-leads-today", R(<ml.MyLeadsTodayCard data={{ items: [it(1), it(2), it(3)], newToday: 2, waiting: 1 } as never} />) + R(<ml.MyLeadsTodayCard data={{ items: [], newToday: 0, waiting: 0 } as never} />) + R(<ml.MyLeadsTodayCard data={{ items: [it(2)], newToday: 1, waiting: 0 } as never} />) + R(<ml.MyLeadsTodayCard data={{ items: [it(2), it(4)], newToday: 5, waiting: 3 } as never} />));
  }
  const oc = await imp<typeof import("@/components/orders/order-card")>("@/components/orders/order-card");
  if (oc) {
    const stages = [{ key: "new", label: "Новый" }, { key: "measure", label: "Замер" }, { key: "quote", label: "КП" }];
    for (const key of ["record_measure", "build_quote", "send_quote", "new_quote_version", "quote_waiting", "remind_quote", "request_prepay", "mark_fabric_ordered", "mark_fabric_arrived", "to_sewing", "mark_ready", "arrange_delivery", "collect_payment", "close_order", "ask_review", "set_pickup", "picked_up", "reopen"]) sec(`orders/order-next-step ${key}`, R(<oc.OrderNextStep orderId="o1" step={{ key, label: "Шаг", hint: "Подсказка" } as never} stages={stages} current="measure" inboxHref="/inbox/1" canEdit={true} />));
    for (const kind of ["sewing", "cleaning"] as const) sec(`orders/order-props ${kind}`, R(<oc.OrderProps orderId="o1" kind={kind} users={[{ id: "u1", name: "Анна" } as never]} fabric={[{ key: "ordered", label: "Заказана" }]} canEdit={true} o={{ assigneeId: "u1", dueAt: "2026-11-30T09:00:00Z", measureAt: null, pickupAt: null, deliveryAt: null, address: "Рига", fabricStatus: "ordered" }} />) + R(<oc.OrderProps orderId="o1" kind={kind} users={[]} fabric={[]} canEdit={false} o={{ assigneeId: null, dueAt: null, measureAt: null, pickupAt: null, deliveryAt: null, address: "", fabricStatus: null }} />));
    const tasks = [{ id: "a", title: "Замер", done: false, dueAt: "2026-11-19T09:00:00Z", assignee: "Анна", parentId: null, overdue: true }, { id: "b", title: "Пошив", done: true, dueAt: null, assignee: null, parentId: "a", overdue: false }];
    for (const sewing of [true, false]) sec(`orders/production-tasks ${sewing}`, R(<oc.ProductionTasks orderId="o1" tasks={tasks} canEdit={true} sewing={sewing} />) + R(<oc.ProductionTasks orderId="o1" tasks={[]} canEdit={false} sewing={sewing} />));
    sec("orders/order-task-form", R(<oc.OrderTaskForm orderId="o1" users={[{ id: "u1", name: "Анна" } as never]} me="u1" />));
  }
  const pb = await imp<typeof import("@/components/orders/payments-block")>("@/components/orders/payments-block");
  if (pb) {
    const pays = [{ id: "p1", paidAt: "2026-11-10T09:00:00Z", amountCents: 50000, method: "cash", kind: "prepay", note: "аванс", by: "Анна", voidedAt: null, voidReason: null }, { id: "p2", paidAt: "2026-11-12T09:00:00Z", amountCents: 20000, method: "card", kind: "payment", note: "", by: "Анна", voidedAt: "2026-11-13T09:00:00Z", voidReason: "ошибка" }];
    sec("orders/payments-block", R(<pb.PaymentsBlock orderId="o1" totalCents={120000} paidCents={50000} prepaidCents={50000} prepayCents={60000} prepayPercent={50} payments={pays} canVoid={true} />) + R(<pb.PaymentsBlock orderId="o1" totalCents={0} paidCents={0} prepaidCents={0} prepayCents={0} prepayPercent={null} payments={[]} canVoid={false} />));
  }
  const mt = await imp<typeof import("@/components/orders/measure-table")>("@/components/orders/measure-table");
  if (mt) sec("orders/measure-table", R(<mt.MeasureTable orderId="o1" initial={[{ room: "Кухня", windows: 2, kind: "Штора", widthCm: 200, heightCm: 250, fabric: "лён", fold: "2", note: "угол" } as never]} />) + R(<mt.MeasureTable orderId="o1" initial={[]} />) + R(<mt.MeasureTable orderId="o1" initial={[]} readOnly />));
  const ai = await imp<Record<string, AnyC>>("@/components/orders/ai-tools");
  if (ai) for (const [k, C] of Object.entries(ai)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`orders/ai-tools ${k}`, R(<C {...({ orderId: "o1", items: [], onApply: () => {}, onUse: () => {}, readOnly: false } as Any)} />));
  const ip = await imp<typeof import("@/components/inbox/ai-panel")>("@/components/inbox/ai-panel");
  if (ip) sec("inbox/ai-panel", R(<ip.AiPanel conversationId="v1" triage={{ runId: "r1", output: { intent: "quote", urgency: "high", language: "ru", reason: "хочет цену" }, at: "2026-11-20T07:00:00Z", review: null } as never} summary={{ runId: "r2", output: { summary: "Клиент спрашивает цену", points: [] }, at: "2026-11-20T07:00:00Z", review: null, stale: true } as never} onUse={() => {}} />) + R(<ip.AiPanel conversationId="v1" triage={null as never} summary={null as never} onUse={() => {}} />));
  const th = await imp<typeof import("@/components/inbox/thread")>("@/components/inbox/thread");
  if (th) {
    sec("inbox/thread fillVars", J([th.fillVars("Здравствуйте, {имя}! {x}", { имя: "Анна" })]));
    for (const s of ["open", "snoozed", "closed"]) sec(`inbox/conv-actions ${s}`, R(<th.ConvActions id="v1" status={s} assignedToMe={s === "open"} />));
    sec("inbox/context-actions", R(<th.ContextActions contactId="c1" business="homestory" businesses={["polar", "homestory"] as never} contactName="Анна" dealId="d1" />) + R(<th.ContextActions contactId="c1" business="polar" businesses={["polar"] as never} contactName="Иван" dealId={null as never} />));
    const msgs = [{ id: "m1", direction: "in", body: "Здравствуйте", at: "2026-11-20T07:00:00Z", status: "delivered", authorName: null }, { id: "m2", direction: "out", body: "Добрый день", at: "2026-11-20T07:05:00Z", status: "failed", authorName: "Анна" }, { id: "m3", direction: "note", body: "Заметка", at: "2026-11-20T07:06:00Z", status: "sent", authorName: "Анна" }];
    const tprops = { conversationId: "v1", messages: msgs, templates: [{ id: "t1", title: "Привет", body: "Здравствуйте, {имя}!" }], contactName: "Анна", contactPhone: "+37100000000", vars: { имя: "Анна" }, channel: "whatsapp", channelLabel: "WhatsApp", triage: null, summary: null };
    sec("inbox/thread", R(<th.Thread {...(tprops as Any)} canSend={true} windowClosed={false} manualDialog={false} />) + R(<th.Thread {...(tprops as Any)} canSend={false} windowClosed={true} manualDialog={true} />) + R(<th.Thread {...({ ...tprops, messages: [] } as Any)} canSend={true} windowClosed={false} manualDialog={false} />));
  }
  const ni = await imp<Record<string, AnyC>>("@/components/inbox/new-interaction");
  if (ni) for (const [k, C] of Object.entries(ni)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`inbox/new-interaction ${k}`, R(<C {...({ contactId: "c1", businesses: ["polar", "homestory"], business: "polar", onDone: () => {} } as Any)} />));
  const cs = await imp<Record<string, AnyC>>("@/components/inbox/client-sheet");
  if (cs) for (const [k, C] of Object.entries(cs)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`inbox/client-sheet ${k}`, R(<C {...({ contactId: "c1", name: "Анна" } as Any)} />));
  const forms = await imp<Record<string, AnyC>>("@/components/crm/forms");
  if (forms) for (const [k, C] of Object.entries(forms)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`crm/forms ${k}`, R(<C {...({ businesses: ["polar", "homestory"], business: "polar", users: [{ id: "u1", name: "Анна" }], people: [], stages: [{ key: "new", label: "Новая" }], contactId: "c1", contacts: [] } as Any)} />));
  const da = await imp<Record<string, AnyC>>("@/components/crm/deal-actions");
  if (da) for (const [k, C] of Object.entries(da)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`crm/deal-actions ${k}`, R(<C {...({ id: "d1", dealId: "d1", stage: "new", status: "open", stages: [{ key: "new", label: "Новая" }, { key: "won", label: "Выиграна" }], canEdit: true, orderId: null, contactId: "c1" } as Any)} />));
  const te = await imp<Record<string, AnyC>>("@/components/tasks/templates-editor");
  if (te) for (const [k, C] of Object.entries(te)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`tasks/templates-editor ${k}`, R(<C {...({ templates: [], initial: [], people: [] } as Any)} />));
  for (const f of ["quick-add", "outbox", "for-entity", "handoff-button", "task-row"]) {
    const m = await imp<Record<string, AnyC>>(`@/components/tasks/${f}`);
    if (m) for (const [k, C] of Object.entries(m)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`tasks/${f} ${k}`, R(<C {...({ people: [{ id: "u1", name: "Анна", job: "Админ" }], meId: "u1", entityType: "order", entityId: "o1", items: [], rows: [], row: { id: "t1", number: 1, title: "Задача", status: "todo", priority: "normal", business: "polar", dueAt: null, assigneeId: null, assigneeName: null, kind: "task", labels: [], comments: 0, files: 0, checkDone: 0, checkTotal: 0, subtasks: 0, needsReview: false } } as Any)} />));
  }
  for (const f of ["order-actions", "stage-dialog", "items-editor", "print-button"]) {
    const m = await imp<Record<string, AnyC>>(`@/components/orders/${f}`);
    if (m) for (const [k, C] of Object.entries(m)) if (/^[A-Z]/.test(k) && !/^[A-Z0-9_]+$/.test(k) && typeof C === "function") sec(`orders/${f} ${k}`, R(<C {...({ orderId: "o1", id: "o1", stage: "new", stages: [{ key: "new", label: "Новый" }], items: [], initial: [], canEdit: true, kind: "sewing", totalCents: 100000, paidCents: 0 } as Any)} />));
  }
  return out.join("\n\n") + "\n";
}

describe("ru-экраны клиентов, заказов, задач не изменились после выноса строк", () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-20T20:00:00Z")); });
  afterAll(() => { vi.useRealTimers(); });
  it("снимок совпадает с золотым файлом", async () => {
    const got = await dump();
    const file = new URL("./__golden__/i18n-ru-lv1.txt", import.meta.url);
    if (process.env.UPDATE_GOLDEN === "1") writeFileSync(file, got);
    if (process.env.GOLDEN_OUT) writeFileSync(process.env.GOLDEN_OUT, got);
    expect(got).toBe(readFileSync(file, "utf8"));
  });
  it("в lv те же экраны рисуются без пустот и без ключей наружу", async () => {
    const lv = await withLocale("lv", dump);
    expect(lv).not.toContain(">undefined<");
    expect(lv).not.toMatch(/(?<![\w/.-])(common|clients|orders|tasks|bookings)\.[a-zA-Z]+\.[a-zA-Z0-9]{3,}(?![\w-])/);
    expect(lv.length).toBeGreaterThan(5_000);
  });
});
