/** П3: ExecState is computed (03-spec §4.3): all 10 states, from the approval row, the executor result and delivery facts. */
import { describe, it, expect } from "vitest";
import { execState, manualText, countdown, type ExecInput } from "@/lib/approvals/exec-state";
import { EXEC_STATES } from "@/lib/contracts";

const NOW = new Date("2026-11-20T08:00:00Z"); // 10:00 Riga
const at = (iso: string) => new Date(iso);
const base: ExecInput = { kind: "content.plan", status: "approved", decidedAt: at("2026-11-20T07:50:00Z"), undoUntil: null, executedAt: at("2026-11-20T07:50:05Z"), execError: null, reversible: true };

describe("execState: 10 states", () => {
  it("undo_window: batch inside the window, with a countdown", () => {
    const r = execState({ ...base, executedAt: null, undoUntil: new Date(NOW.getTime() + 9 * 60_000 + 41_000) }, NOW)!;
    expect(r.state).toBe("undo_window");
    expect(r.text).toBe("Выполнится через 9:41");
    expect(countdown(new Date(NOW.getTime() + 5000), NOW)).toBe("0:05");
  });
  it("scheduled: a post queued for a time, cancel until the minute before", () => {
    const r = execState({ ...base, kind: "post.publish", reversible: false, executedAt: at("2026-11-20T07:55:00Z"), scheduledAt: at("2026-11-20T10:00:00Z") }, NOW)!; // 12:00 Riga
    expect(r.state).toBe("scheduled");
    expect(r.text).toBe("Запланировано на 12:00 · отменить можно до 11:59");
  });
  it("scheduled: decided but the executor has not run yet and nothing is wrong (no false «Сделано»)", () => {
    expect(execState({ ...base, executedAt: null }, NOW)!.state).toBe("scheduled");
  });
  it("needs_manual: a reply without a channel, until the person marks it done", () => {
    const r = execState({ ...base, kind: "message.send", manual: { text: manualText("message.send") } }, NOW)!;
    expect(r.state).toBe("needs_manual");
    expect(r.text).toBe("Записано. Нужен ваш шаг: отправьте текст сами");
    expect(manualText("ads.pause")).toMatch(/только право чтения Meta/);
    expect(execState({ ...base, kind: "message.send", manual: { done: true } }, NOW)!.state).toBe("done");
  });
  it("done: reversible and executed", () => {
    const r = execState(base, NOW)!;
    expect(r.state).toBe("done");
    expect(r.text).toBe("Сделано 09:50");
  });
  it("done_irreversible: the post went out, cannot be recalled", () => {
    const r = execState({ ...base, kind: "post.publish", reversible: false }, NOW)!;
    expect(r.state).toBe("done_irreversible");
    expect(r.text).toBe("Опубликовано 09:50 · вернуть нельзя");
    expect(execState({ ...base, kind: "quote.send", reversible: false }, NOW)!.text).toMatch(/^Сделано .* · вернуть нельзя$/);
  });
  it("failed: the executor returned an error; nothing is done", () => {
    const r = execState({ ...base, executedAt: null, execError: "Instagram отклонил картинку (размер)" }, NOW)!;
    expect(r.state).toBe("failed");
    expect(r.text).toBe("Не удалось: Instagram отклонил картинку (размер). Ничего не выполнено");
  });
  it("cancelled: cancelled inside the window", () => {
    const r = execState({ ...base, status: "cancelled", executedAt: null, decidedAt: at("2026-11-20T09:42:00Z") }, NOW)!;
    expect(r.state).toBe("cancelled");
    expect(r.text).toBe("Отменено в 11:42 — ничего не сделано");
  });
  it("rejected: «Нет» with the reason", () => {
    expect(execState({ ...base, status: "rejected", rejectReason: "Не наш тон" }, NOW)!.text).toBe("Нет · Не наш тон");
    expect(execState({ ...base, status: "rejected" }, NOW)!.text).toBe("Нет · не сейчас");
  });
  it("expired: silence longer than the term", () => {
    const r = execState({ ...base, status: "expired" }, NOW)!;
    expect(r).toMatchObject({ state: "expired", text: "Истекло — ничего не сделано" });
  });
  it("stale: the object changed (pending or superseded)", () => {
    expect(execState({ ...base, status: "pending", stale: true }, NOW)!.state).toBe("stale");
    expect(execState({ ...base, status: "superseded" }, NOW)!.state).toBe("stale");
  });
  it("pending and fresh has no exec state", () => {
    expect(execState({ ...base, status: "pending", decidedAt: null, executedAt: null }, NOW)).toBeNull();
  });
  it("all 10 contract states are reachable", () => {
    const got = new Set([
      execState({ ...base, executedAt: null, undoUntil: new Date(NOW.getTime() + 60_000) }, NOW),
      execState({ ...base, scheduledAt: new Date(NOW.getTime() + 3_600_000) }, NOW),
      execState({ ...base, manual: {} }, NOW), execState(base, NOW), execState({ ...base, reversible: false }, NOW),
      execState({ ...base, executedAt: null, execError: "x" }, NOW), execState({ ...base, status: "cancelled" }, NOW),
      execState({ ...base, status: "rejected" }, NOW), execState({ ...base, status: "expired" }, NOW), execState({ ...base, status: "superseded" }, NOW),
    ].map((r) => r!.state));
    expect([...got].sort()).toEqual([...EXEC_STATES].sort());
  });
});
