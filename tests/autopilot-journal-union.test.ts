import { describe, expect, it } from "vitest";
import { fromAds, fromAiRun, fromApproval, fromRun, mergeUnion } from "@/lib/autopilot/journal-union";
import { EXEC_STATES } from "@/lib/contracts";

const T = (s: string) => new Date(`2030-01-16T${s}:00+02:00`);
const NOW = T("14:00");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mk = <X,>(o: Record<string, unknown>) => o as unknown as X;
type A = Parameters<typeof fromApproval>[0]; type R = Parameters<typeof fromRun>[0]; type D = Parameters<typeof fromAds>[0]; type I = Parameters<typeof fromAiRun>[0];

const approval = (o: Record<string, unknown> = {}) => mk<A>({ id: "a1", kind: "post.publish", title: "Опубликовать пост", status: "approved", decidedBy: "u1", decidedVia: "web", decidedAt: T("10:00"), createdAt: T("09:00"),
  undoUntil: null, executedAt: T("10:01"), execError: null, closedReason: null, rejectReason: null, reversible: "no", aiRunId: "x1", comment: null, ...o });

describe("журнал: источники", () => {
  it("решение владельца: метка «человек» с именем и ExecState", () => {
    const e = fromApproval(approval(), "Глеб", NOW)!;
    expect(e).toMatchObject({ origin: "approval", source: "human", actor: "Глеб", exec: { state: "done_irreversible" } });
    expect(e.exec!.text).toMatch(/вернуть нельзя/);
  });
  it("ждущее решение в журнал не попадает", () => {
    expect(fromApproval(approval({ status: "pending" }), null, NOW)).toBeNull();
  });
  it("истекло без решающего: источник — предложивший (ИИ / правило)", () => {
    expect(fromApproval(approval({ status: "expired", decidedBy: null, decidedVia: "system", executedAt: null }), null, NOW)).toMatchObject({ source: "ai", exec: { state: "expired" } });
    expect(fromApproval(approval({ status: "expired", decidedBy: null, decidedVia: "system", executedAt: null, aiRunId: null }), null, NOW)).toMatchObject({ source: "rule" });
  });
  it("«Нет» и ошибка исполнения", () => {
    expect(fromApproval(approval({ status: "rejected", executedAt: null, rejectReason: "Дорого" }), "Глеб", NOW)!.exec).toMatchObject({ state: "rejected" });
    expect(fromApproval(approval({ executedAt: null, execError: "нет доступа" }), "Глеб", NOW)!.exec).toMatchObject({ state: "failed" });
  });
  it("запуск правила: «правило», с ИИ-вызовом — «ИИ»; запуск с решением не дублируется", () => {
    const run = (o: Record<string, unknown> = {}) => mk<R>({ id: "r1", ruleKey: "crm.new_lead", status: "succeeded", startedAt: T("08:00"), finishedAt: T("08:01"), approvalId: null, aiRunId: null, entityType: "task", entityId: "t1", reason: null, error: null, ...o });
    expect(fromRun(run())).toMatchObject({ source: "rule", exec: { state: "done" }, title: "Первый ответ на заявку", href: "/tasks?task=t1" });
    expect(fromRun(run({ aiRunId: "x" }))!.source).toBe("ai");
    expect(fromRun(run({ approvalId: "a1" }))).toBeNull();
    expect(fromRun(run({ status: "failed", error: "сбой" }))!.exec).toMatchObject({ state: "failed" });
    expect(fromRun(run({ status: "skipped", reason: "Пауза" }))).toMatchObject({ exec: null, note: "Пауза" });
  });
  it("реклама: человек / ИИ / правило, статусы в ExecState", () => {
    const ad = (o: Record<string, unknown> = {}) => mk<D>({ id: "d1", kind: "pause", targetLevel: "campaign", targetExternalId: "123", status: "ok", initiator: "user", model: null, executedAt: T("07:00"), sentAt: null, createdAt: T("06:59"), errorRedacted: null, ...o });
    expect(fromAds(ad())).toMatchObject({ source: "human", exec: { state: "done" } });
    expect(fromAds(ad({ initiator: "autopilot", model: "m" }))!.source).toBe("ai");
    expect(fromAds(ad({ initiator: "protect" }))!.source).toBe("rule");
    expect(fromAds(ad({ status: "failed" }))!.exec!.state).toBe("failed");
    expect(fromAds(ad({ status: "queued" }))!.exec!.state).toBe("scheduled");
  });
  it("вызов модели: ИИ; ручной шаг — человек", () => {
    const ai = (o: Record<string, unknown> = {}) => mk<I>({ id: "i1", agentKey: "owner_brief", mode: "ai", status: "succeeded", createdAt: T("06:00"), finishedAt: T("06:00"), error: null, reason: null, ...o });
    expect(fromAiRun(ai())).toMatchObject({ source: "ai", exec: { state: "done" } });
    expect(fromAiRun(ai({ mode: "human", status: "manual_done" }))!.source).toBe("human");
    expect(fromAiRun(ai({ status: "manual_pending", mode: "human" }))!.exec!.state).toBe("needs_manual");
  });
});

describe("журнал: порядок и честность", () => {
  it("свежее сверху, источники перемешаны, лимит соблюдается", () => {
    const ap = fromApproval(approval(), "Глеб", NOW)!;
    const rn = fromRun(mk<R>({ id: "r1", ruleKey: "crm.deal_stale", status: "succeeded", startedAt: T("12:00"), finishedAt: T("12:00"), approvalId: null, aiRunId: null, entityType: null, entityId: null, reason: null, error: null }))!;
    const ad = fromAds(mk<D>({ id: "d1", kind: "pause", targetLevel: "campaign", targetExternalId: "1", status: "ok", initiator: "user", model: null, executedAt: T("11:00"), createdAt: T("11:00"), sentAt: null, errorRedacted: null }));
    const ai = fromAiRun(mk<I>({ id: "i1", agentKey: "k", mode: "ai", status: "succeeded", createdAt: T("13:00"), finishedAt: T("13:00"), error: null, reason: null }));
    const all = mergeUnion({ approvals: [ap], runs: [rn], ads: [ad], aiRuns: [ai] });
    expect(all.map((x) => x.origin)).toEqual(["ai_run", "run", "ads", "approval"]);
    expect(mergeUnion({ approvals: [ap], runs: [rn], ads: [ad], aiRuns: [ai] }, 2)).toHaveLength(2);
  });
  it("ExecState всегда из списка контракта; текстов с обещанием отмены нет, кроме окна отмены", () => {
    const rows = [
      fromApproval(approval(), "Г", NOW)!, fromApproval(approval({ executedAt: null, undoUntil: T("14:10") }), "Г", NOW)!,
      fromApproval(approval({ status: "cancelled", executedAt: null }), "Г", NOW)!,
    ];
    for (const r of rows) expect(EXEC_STATES).toContain(r.exec!.state);
    const done = rows[0].exec!.text + fromRun(mk<R>({ id: "r", ruleKey: "k", status: "succeeded", startedAt: T("01:00"), finishedAt: T("01:00"), approvalId: null, aiRunId: null, entityType: null, entityId: null, reason: null, error: null }))!.exec!.text;
    expect(done).not.toMatch(/отмен|вернуть можно/i);
    expect(rows[1].exec!.state).toBe("undo_window");
  });
});
