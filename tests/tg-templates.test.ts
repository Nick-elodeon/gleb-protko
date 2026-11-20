/** M1-10: texts of the nine notification types (pure), the catalog, and the rendering to Telegram (buttons, panel link instead of danger). */
import { describe, it, expect } from "vitest";
import * as T from "@/lib/marketing/notify/templates";
import { MKT_NOTIFY_TYPES, isCriticalKind, typeOf } from "@/lib/marketing/notify/catalog";
import { CRITICAL_KINDS } from "@/lib/notify/telegram";

describe("catalog", () => {
  it("nine types; 2, 3, 6, 7 are critical; the rest are not", () => {
    expect(MKT_NOTIFY_TYPES).toHaveLength(9);
    expect(MKT_NOTIFY_TYPES.filter((t) => t.critical).map((t) => t.n)).toEqual([2, 3, 6, 7]);
    expect(CRITICAL_KINDS).toHaveLength(5);
    expect(isCriticalKind("mkt_recommend")).toBe(false);
    expect(typeOf("mkt_recommend")?.type).toBe("marketing.recommend");
  });
});

describe("templates", () => {
  const cards = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Карточка ${i + 1}`, objectName: `Камп ${i + 1}` }));
  it("type 4: nothing without cards; at most three lines; the rest is counted", () => {
    expect(T.recommendations("polar", [])).toBeNull();
    const r = T.recommendations("polar", cards(5))!;
    expect(r.body.split("\n")).toHaveLength(4);
    expect(r.body).toContain("И ещё 2 в кабинете.");
    expect(r.body).not.toContain("Карточка 4");
    expect(r.title).toContain("Polar");
    expect(r.title).toContain("3 рекомендации");
    expect(T.recommendations("homestory", cards(1))!.title).toContain("одна рекомендация");
  });
  it("type 4 stays within the button set: open + snooze, no dangerous action", () => {
    const r = T.recommendations("polar", cards(2))!;
    expect(r.actions.map((a) => a.key)).toEqual(["open", T.MK_SNOOZE]);
  });
  it("critical types with a dangerous action turn it into a panel link", () => {
    for (const r of [T.alarm("polar", "К", "потолок"), T.autopause("polar", "К", "нет заявок")]) {
      const keys = T.stepUp(r.actions).map((a) => a.key);
      expect(keys).not.toContain("pause"); expect(keys).not.toContain("resume");
      expect(T.stepUp(r.actions)[0]).toEqual({ key: "open", label: "Открыть в панели" });
    }
  });
  it("type 6: three kinds of failure, each with a plain text and only the panel link", () => {
    expect(T.connection("polar", "Meta", "token_expiring", { daysLeft: 6 }).body).toMatch(/через 6 дн/);
    expect(T.connection("polar", "Meta", "token_expiring", { daysLeft: 1 }).body).toMatch(/через 1 день/);
    expect(T.connection("polar", "Meta", "no_link").body).toMatch(/Нет связи с Meta/);
    const bot = T.connection(null, "Telegram", "bot_api");
    expect(bot.body).toMatch(/Бот не отвечает/);
    expect(bot.actions.map((a) => a.key)).toEqual(["open"]);
  });
  it("type 7 and type 8", () => {
    expect(T.killswitch("polar", "Глеб", 3).body).toMatch(/3 кампаний/);
    expect(T.killswitch(null, "Глеб", 1).title).toBe("Вся реклама: нажат выключатель");
    expect(T.poolBot("Фото сохранено", { count: 2, needsReview: true }).body).toMatch(/проверка людей/);
  });
  it("long texts are cut, and every message has an href", () => {
    const r = T.attention("polar", "я".repeat(500));
    expect(r.body.length).toBeLessThanOrEqual(220);
    for (const x of [r, T.weekly("polar", { spendCents: 12345, leads: 4, cards: 2 }), T.result("polar", "ок")]) expect(x.href).toMatch(/^\//);
    expect(T.weekly("polar", { spendCents: 12345, leads: 4, cards: 2 }).body).toContain("123,45");
  });
});

describe("M3-9: types 5 and 9, unknown outcome", () => {
  it("type 5: 3 and 7 days; «worse» offers the return only through the panel (no spending button)", () => {
    const better = T.resultFollowUp("polar", { objectName: "Охват города", platform: "meta", days: 3, verdict: "better", line: "Стало лучше: цена заявки 10 € → 7 €." });
    expect(better.kind).toBe("mkt_result");
    expect(better.title).toBe("Polar Recovery Club · Meta «Охват города»: через 3 дн. стало лучше");
    const worse = T.resultFollowUp("homestory", { objectName: "Шторы", platform: "google", days: 7, verdict: "worse", line: "Стало хуже." });
    expect(worse.body).toContain("Можно вернуть как было — в панели");
    expect(worse.actions.map((a) => a.key)).toEqual(["open", T.MK_SEEN]);
    expect(worse.actions[0].label).toBe("Открыть в панели");
    expect(worse.href).toMatch(/^\/marketing\/assistant/);
  });
  it("type 9: the checked text and the shooting request, one «Открыть»", () => {
    const w = T.weeklyReport("polar", "За неделю потрачено 50 €.", { shootRequest: "2 клипа P-07" });
    expect(w.kind).toBe("mkt_weekly");
    expect(w.body).toContain("Снять на неделе: 2 клипа P-07");
    expect(w.actions.map((a) => a.key)).toEqual(["open", T.MK_SEEN]);
  });
  it("unknown outcome is critical (type 6) and says nothing is repeated", () => {
    const u = T.unknownOutcome("polar", "meta", "Группа 1");
    expect(isCriticalKind(u.kind)).toBe(true);
    expect(u.body).toMatch(/не повторяли/);
  });
});
