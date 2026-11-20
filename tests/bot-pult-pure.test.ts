/** Wave 2D: pure parts of the Telegram pult (routing of free text, vacation phrase, texts and keyboards). No DB. */
import { describe, it, expect } from "vitest";
import { explicitTask, isTaskText, onlyOpen, parseVacation, isVacationText } from "@/lib/tgpult/intent";
import { renderApproval, renderDigest, renderTaskCreated, renderVacation, DIGEST_MAX_LINES } from "@/lib/tgpult/render";
import { parseQuickAdd } from "@/lib/quickadd";

process.env.APP_URL = "https://polar.example.com";

const users = [{ id: "u-anna", name: "Анна" }, { id: "u-igor", name: "Игорь" }, { id: "u-gleb", name: "Глеб Протько" }];
// Sunday 15 Nov 2026, 12:00 Riga.
const NOW = new Date("2026-11-15T10:00:00Z");
const chips = (t: string) => parseQuickAdd(t, { users, now: NOW }).chips;

describe("free text: task or a question for the assistant", () => {
  it("«Анне: позвонить Иванову завтра до 12» is a task", () => {
    expect(isTaskText("Анне: позвонить Иванову завтра до 12", chips("Анне: позвонить Иванову завтра до 12"), false)).toBe(true);
  });
  it("a question is never a task, even with a date", () => {
    for (const q of ["Сколько записей завтра?", "сделай сторис на завтра", "Что у Анны на пятницу", "Show me tomorrow"]) {
      expect(isTaskText(q, chips(q), false), q).toBe(false);
    }
  });
  it("text without an assignee or a date stays with the assistant; with «Задача:» it is a task", () => {
    expect(isTaskText("позвонить Иванову", chips("позвонить Иванову"), false)).toBe(false);
    const e = explicitTask("Задача: позвонить Иванову");
    expect(e).toEqual({ explicit: true, text: "позвонить Иванову" });
    expect(isTaskText(e.text, [], e.explicit)).toBe(true);
    expect(explicitTask("+ купить ткань").text).toBe("купить ткань");
    expect(explicitTask("задача выполнена").explicit).toBe(false);
  });
  it("an empty text is nothing", () => {
    expect(isTaskText("  ", [], true)).toBe(false);
  });
});

describe("approvals: client texts and money are «Открыть» only", () => {
  it("money, quotes, campaigns, discounts, reminders", () => {
    expect(onlyOpen({ kind: "post.publish", amountCents: null })).toBe(false);
    expect(onlyOpen({ kind: "post.publish", amountCents: 12000 })).toBe(true);
    for (const k of ["quote.send", "campaign.send", "discount", "message.send", "debt.reminder", "payment.refund"]) expect(onlyOpen({ kind: k, amountCents: null }), k).toBe(true);
  });
  it("a safe approval has «Да / Нет / Комментарий» and «Открыть», ids only; a risky one only «Открыть»", () => {
    const safe = renderApproval({ id: "a1", kind: "post.publish", title: "Пост «Утренний лёд»", amountCents: null, authorId: null, business: null, status: "pending" });
    expect(safe.keyboard[0].map((b) => b.callback_data ?? b.url)).toEqual(["appr:a1:ok", "appr:a1:no", "appr:a1:cm", "https://polar.example.com/decisions?open=a1"]);
    const risky = renderApproval({ id: "a2", kind: "quote.send", title: "КП №12 Беловой", amountCents: 120000, authorId: null, business: null, status: "pending" });
    expect(risky.keyboard[0]).toHaveLength(1);
    expect(risky.keyboard[0][0].url).toContain("/decisions?open=a2");
    expect(JSON.stringify(risky.keyboard)).not.toContain("appr:a2:ok");
    for (const b of safe.keyboard.flat()) expect((b.callback_data ?? "").length).toBeLessThanOrEqual(64);
  });
});

describe("digest text", () => {
  it("at most 10 lines in all, buttons carry the counts", () => {
    const lines = Array.from({ length: 14 }, (_, i) => `Строка ${i + 1}`);
    const m = renderDigest("daily", "16.11", lines, { decisions: 12, green: 9 });
    expect(m.html.split("\n").length).toBeLessThanOrEqual(DIGEST_MAX_LINES);
    expect(m.html).toContain("Утро");
    const labels = m.keyboard.flat().map((b) => b.text);
    expect(labels).toContain("Решения (12)");
    expect(labels).toContain("Утвердить зелёные (9)");
  });
  it("no counts → no buttons for them", () => {
    const m = renderDigest("evening", "16.11", ["Оплат сегодня: 3"], { decisions: 0, green: 0 });
    expect(m.keyboard.flat().map((b) => b.text)).toEqual(["Открыть панель"]);
  });
});

describe("«Создал T-215 · @Анна · завтра 12:00 · Иванов»", () => {
  it("renders the line and the buttons", () => {
    const m = renderTaskCreated({ id: "t1", number: 215, title: "позвонить Иванову", dueAt: new Date("2026-11-16T10:00:00Z"), dueHasTime: true, assigneeName: "Анна", contactName: "Иванов" }, NOW);
    expect(m.html).toContain("Создал <b>T-215</b> · @Анна · завтра 12:00 · Иванов");
    expect(m.keyboard[0][0]).toEqual({ text: "Отменить", callback_data: "tq:t1:undo" });
    expect(m.keyboard[0][1].url).toBe("https://polar.example.com/tasks/215");
  });
});

describe("«Отпуск с 20 по 27, Анна до 100 €»", () => {
  it("dates, delegate and limit", () => {
    expect(isVacationText("Отпуск с 20 по 27, Анна до 100 €")).toBe(true);
    expect(isVacationText("отпускные посчитать")).toBe(false);
    const d = parseVacation("Отпуск с 20 по 27, Анна до 100 €", { users, now: NOW })!;
    expect(d).toMatchObject({ from: "2026-11-20", to: "2026-11-27", delegateId: "u-anna", limitCents: 10000, pauseOutbound: false });
  });
  it("a month in words, a range across months, a pause without a delegate", () => {
    expect(parseVacation("Отпуск 20-27 декабря без рассылок", { users, now: NOW })).toMatchObject({ from: "2026-12-20", to: "2026-12-27", delegateId: null, pauseOutbound: true });
    expect(parseVacation("в отпуск с 28 ноября по 3 декабря Игорь до 250 евро", { users, now: NOW })).toMatchObject({ from: "2026-11-28", to: "2026-12-03", delegateId: "u-igor", limitCents: 25000 });
    expect(parseVacation("Отпуск с 20.12 по 05.01", { users, now: NOW })).toMatchObject({ from: "2026-12-20", to: "2027-01-05" });
  });
  it("no dates → nothing; a passed range without a month moves to the next month", () => {
    expect(parseVacation("Отпуск скоро, Анна", { users, now: NOW })).toBeNull();
    expect(parseVacation("Отпуск с 3 по 7", { users, now: NOW })).toMatchObject({ from: "2026-12-03", to: "2026-12-07" });
  });
  it("a name right after the second date is not lost", () => {
    expect(parseVacation("Отпуск с 20 по 27 Анна", { users, now: NOW })).toMatchObject({ delegateId: "u-anna" });
  });
  it("the draft says that nothing has changed yet", () => {
    const m = renderVacation({ from: "2026-11-20", to: "2026-11-27", delegateId: "u-anna", delegateName: "Анна", limitCents: 10000, pauseOutbound: false });
    expect(m.html).toContain("Анна до 100 €");
    expect(m.html).toContain("ничего не изменено");
    expect(m.keyboard[0].map((b) => b.callback_data)).toEqual(["vac:ok", "vac:edit", "vac:no"]);
  });
});
