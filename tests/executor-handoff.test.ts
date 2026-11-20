/** П9 (§10.3): «Передать исполнителю»: карточка «Сделайте сами» → задача исполнителю с инструкцией; решение уходит ему в ленту; повтор не дублирует. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

const GLEB = "00000000-0000-4000-8000-0000000000a1";
const NIKOLAI = "00000000-0000-4000-8000-0000000000a2";
const IRA = "00000000-0000-4000-8000-0000000000a3"; // менеджер HomeStory без права утверждения
let dbm: typeof import("@/lib/db"), H: typeof import("@/lib/crm/handoff"), E: typeof import("@/lib/crm/executor"), AP: typeof import("@/lib/approvals/service"), M: typeof import("@/lib/mutate");
const D = () => dbm.db();
const gleb = { userId: GLEB, role: "owner", name: "Глеб" } as never;
const nikolai = { userId: NIKOLAI, role: "owner", name: "Николай" } as never;
const ira = { userId: IRA, role: "manager", name: "Ира" } as never;

beforeAll(async () => { dbm = await import("@/lib/db"); H = await import("@/lib/crm/handoff"); E = await import("@/lib/crm/executor"); AP = await import("@/lib/approvals/service"); M = await import("@/lib/mutate"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  await D().insert(dbm.schema.users).values([
    { id: GLEB, email: "gleb@test.local", name: "Глеб", passwordHash: "x", role: "owner", job: "owner", canApprove: true },
    { id: NIKOLAI, email: "nikolai@test.local", name: "Николай", passwordHash: "x", role: "owner", job: "owner", canApprove: true },
    { id: IRA, email: "ira@test.local", name: "Ира", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"] },
  ]);
});

async function selfDoCard() {
  return M.withTx((tx) => AP.requestApproval(tx, {
    kind: "ads.pause", entity: { type: "ads_object", id: "obj-1" }, title: "Поставьте на паузу «Реклама новичкам»: 90 € за 14 дн., 0 заявок",
    summary: "В Ads Manager откройте объект и нажмите «Выключить». Панель сама этого не делает.", why: "Период: 2026-11-04 — 2026-11-17, по данным Meta.",
    payload: { selfDo: true }, preview: { manualHref: "https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1", rows: [["Где", "Ads Manager"], ["Потрачено", "90 €"]] },
    risk: "low", reversible: true, requestedBy: null, business: "homestory", notify: false,
  } as never));
}
const tasks = () => D().select().from(dbm.schema.tasks);

describe("исполнитель", () => {
  it("не назначен: понятный отказ со ссылкой на «Команду», задача не создаётся", async () => {
    const ap = await selfDoCard();
    const err = await H.handoffToExecutor(gleb, { approvalId: ap.id }).catch((e) => e as Error & { httpStatus?: number; extra?: { href?: string } });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/Исполнитель не назначен/);
    expect((err as { httpStatus: number }).httpStatus).toBe(409);
    expect((err as { extra: { href: string } }).extra.href).toBe("/settings/team");
    expect(await tasks()).toHaveLength(0);
  });

  it("назначается выбором в настройках (settings.executorUserId); старый список почт тоже работает", async () => {
    await E.setExecutorUserId(NIKOLAI);
    expect((await E.resolveExecutor())?.id).toBe(NIKOLAI);
    expect(await E.isExecutor(nikolai)).toBe(true);
    expect(await E.isExecutor(gleb)).toBe(false);
    await E.setExecutorUserId(null);
    expect(await E.resolveExecutor()).toBeNull();
    await D().execute(sql`insert into settings (key, business, value) values ('executors', null, '{"emails":["Nikolai@test.local"]}'::jsonb)`);
    expect((await E.resolveExecutor())?.id).toBe(NIKOLAI);
    expect(await E.isExecutor(nikolai)).toBe(true);
  });

  it("исполнителем нельзя назначить менеджера или несуществующего человека", async () => {
    await expect(E.setExecutorUserId(IRA)).rejects.toThrow(/только владелец/);
    await expect(E.setExecutorUserId("00000000-0000-4000-8000-0000000000ff")).rejects.toThrow(/только владелец/);
  });
});

describe("«Передать исполнителю»", () => {
  it("карточка «Сделайте сами» → задача Николаю с инструкцией, ссылкой и сроком; решение переходит к нему", async () => {
    await E.setExecutorUserId(NIKOLAI);
    const ap = await selfDoCard();
    const r = await H.handoffToExecutor(gleb, { approvalId: ap.id });
    expect(r).toMatchObject({ executorId: NIKOLAI, executorName: "Николай", already: false, approvalId: ap.id });
    const [t] = await tasks();
    expect(t).toMatchObject({ assigneeId: NIKOLAI, createdBy: GLEB, business: "homestory", subjectType: "approval", subjectId: ap.id, status: "todo", refKey: `handoff:${ap.id}` });
    expect(t.title).toBe(ap.title);
    expect(t.description).toContain("Что сделать: В Ads Manager откройте объект");
    expect(t.description).toContain("Где: https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1");
    expect(t.description).toContain("Потрачено: 90 €");
    expect(t.description).toContain("Почему: Период: 2026-11-04");
    expect(t.description).toContain(`/decisions?open=${ap.id}`);
    expect(t.description).toMatch(/нажмите «Сделано»/);
    expect(H.isHandoffTask(t)).toBe(true);
    const [a] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, ap.id));
    expect(a.assigneeUserId).toBe(NIKOLAI);
    expect(a.status).toBe("pending"); // не «Нет»: ИИ не учится на передаче как на отказе
    // Николай получил уведомление о задаче
    const notes = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.userId, NIKOLAI));
    expect(notes.length).toBeGreaterThan(0);
  });

  it("повторное нажатие ничего не дублирует", async () => {
    await E.setExecutorUserId(NIKOLAI);
    const ap = await selfDoCard();
    const a = await H.handoffToExecutor(gleb, { approvalId: ap.id });
    const b = await H.handoffToExecutor(gleb, { approvalId: ap.id });
    expect(b).toMatchObject({ taskId: a.taskId, already: true });
    expect(await tasks()).toHaveLength(1);
  });

  it("исполнитель сам себе не передаёт; закрытое решение не передаётся; менеджер без прав на решение получает отказ", async () => {
    await E.setExecutorUserId(NIKOLAI);
    const ap = await selfDoCard();
    await expect(H.handoffToExecutor(nikolai, { approvalId: ap.id })).rejects.toThrow(/Вы и есть исполнитель/);
    await expect(H.handoffToExecutor(ira, { approvalId: ap.id })).rejects.toThrow();
    expect(await tasks()).toHaveLength(0);
    await M.withTx((tx) => AP.decideApproval(tx, ap.id, "reject", M.userActor(GLEB), "не нужно"));
    await expect(H.handoffToExecutor(gleb, { approvalId: ap.id })).rejects.toThrow(/уже закрыто/);
  });

  it("без решения (плашка сбоя): задача с заголовком, инструкцией и ссылкой; ключ не даёт создать вторую", async () => {
    await E.setExecutorUserId(NIKOLAI);
    const a = await H.handoffToExecutor(gleb, { title: "Meta: обновите доступ", instruction: "Данные не обновляются с 18.11.", href: "https://business.facebook.com/settings", key: "meta-stale:2026-11-20" });
    const b = await H.handoffToExecutor(gleb, { title: "Meta: обновите доступ", key: "meta-stale:2026-11-20" });
    expect(b).toMatchObject({ taskId: a.taskId, already: true });
    const [t] = await tasks();
    expect(t).toMatchObject({ assigneeId: NIKOLAI, title: "Meta: обновите доступ" });
    expect(t.description).toContain("Данные не обновляются с 18.11.");
    expect(t.description).toContain("Где: https://business.facebook.com/settings");
    await expect(H.handoffToExecutor(gleb, {})).rejects.toThrow(/Напишите, что передать/);
  });

  it("текст инструкции: только то, что известно, без пустых строк", () => {
    const t = H.handoffText({ title: "Опубликуйте сами: «Весна»" });
    expect(t.split("\n")).toEqual(["Что сделать: Опубликуйте сами: «Весна»", "Когда сделаете, закройте задачу."]);
  });

  it("кнопка «Передать исполнителю»: глагол на кнопке, один компонент для ленты, рекламы и плашки сбоя", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { HandoffButton } = await import("@/components/tasks/handoff-button");
    const html = renderToStaticMarkup(createElement(HandoffButton, { approvalId: "00000000-0000-4000-8000-000000000001" }));
    expect(html).toContain("Передать исполнителю");
    expect(html).toContain("min-h-[44px]");
    expect(renderToStaticMarkup(createElement(HandoffButton, { title: "Meta: обновите доступ", label: "Передать" }))).toContain(">Передать<");
  });
});
