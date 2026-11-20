/** П10 (волна 2): ядро i18n: подстановка, склонение, запасной язык, язык запроса, экраны в lv. */
import { describe, expect, it } from "vitest";
import { format, tr, lookup, plural, normalizeLocale } from "@/i18n/core";
import { t, currentLocale, intlLocale } from "@/i18n";
import { withLocale } from "@/i18n/server";
import { MESSAGES } from "@/i18n/messages";
import { verbsFor } from "@/lib/approvals/verbs";
import { burning } from "@/lib/today/burning";
import { NAV_GROUPS } from "@/components/nav-config";
import { EXEC_VIEW } from "@/components/ui/decision-card";

describe("format", () => {
  it("подставляет параметры как шаблон JS (число, строка, undefined печатается)", () => {
    expect(format("Ждёт вас · {n}", "ru", { n: 7 })).toBe("Ждёт вас · 7");
    expect(format("{a}-{b}", "ru", { a: "x", b: undefined })).toBe("x-undefined");
    expect(format("нет {x}", "ru", {})).toBe("нет {x}");
  });
  it("склонение по правилам языка", () => {
    const m = "{n} {n, plural, one{заявка} few{заявки} many{заявок} other{заявок}}";
    expect([1, 2, 5, 11, 12, 21, 22, 25, 0].map((n) => format(m, "ru", { n }))).toEqual(["1 заявка", "2 заявки", "5 заявок", "11 заявок", "12 заявок", "21 заявка", "22 заявки", "25 заявок", "0 заявок"]);
    const lvm = "{n, plural, one{# pieteikums} other{# pieteikumi}}".replace(/#/g, "{n}");
    expect([1, 2, 11, 21, 0].map((n) => format(lvm, "lv", { n }))).toEqual(["1 pieteikums", "2 pieteikumi", "11 pieteikumi", "21 pieteikums", "0 pieteikumi"]);
    expect(format("{n, plural, =1{решение} other{решений}}", "ru", { n: 1 })).toBe("решение");
    expect(format("{n, plural, =1{решение} other{решений}}", "ru", { n: 3 })).toBe("решений");
  });
  it("скобки в тексте экранируются обратной чертой", () => { expect(format("код \\{x\\} и {n}", "ru", { n: 1 })).toBe("код {x} и 1"); });
  it("plural() для редких мест: 3 формы ru, 2 формы lv", () => {
    const f = { ru: ["действие", "действия", "действий"], lv: ["darbību", "darbības"] } as { ru: [string, string, string]; lv: [string, string] };
    expect([1, 3, 5].map((n) => plural("ru", n, f))).toEqual(["1 действие", "3 действия", "5 действий"]);
    expect([1, 2, 10].map((n) => plural("lv", n, f))).toEqual(["1 darbību", "2 darbības", "10 darbības"]);
  });
});

describe("запасной язык", () => {
  it("нет LV — берётся RU, нет и RU — сам ключ (видно в тесте), язык приводится к ru|lv", () => {
    expect(tr("lv", "today.ownerView.zhdutOtveta")).toBe("Gaida atbildi");
    // перевод есть у всех ключей (тест lv-coverage), поэтому запасной язык проверяем, временно убрав одну LV-строку
    const key = "today.todayFeed.batchTip";
    const saved = MESSAGES.lv[key];
    delete MESSAGES.lv[key];
    try { expect(lookup("lv", key)).toBe(lookup("ru", key)); expect(tr("lv", key)).toBe(MESSAGES.ru[key]); } finally { MESSAGES.lv[key] = saved; }
    expect(lookup("lv", key)).toBe(saved);
    expect(tr("lv", "no.such.key")).toBe("no.such.key");
    expect(normalizeLocale("lv-LV")).toBe("lv");
    expect(normalizeLocale("en")).toBe("ru");
    expect(normalizeLocale(undefined)).toBe("ru");
  });
});

describe("язык запроса", () => {
  it("без запроса — ru; withLocale переключает t() для всего вложенного кода, включая константы со значениями-геттерами", () => {
    expect(currentLocale()).toBe("ru");
    expect(NAV_GROUPS[0].items[0].label).toBe("Сегодня");
    withLocale("lv", () => {
      expect(currentLocale()).toBe("lv");
      expect(intlLocale()).toBe("lv-LV");
      expect(NAV_GROUPS[0].items[0].label).toBe("Šodien");
      expect(EXEC_VIEW.expired.text).toBe("Termiņš beidzās — nekas netika darīts");
      expect(t("common.common.dengi")).toBe("Nauda");
    });
    expect(NAV_GROUPS[0].items[0].label).toBe("Сегодня");
  });
  it("два запроса с разным языком не мешают друг другу", async () => {
    const run = (loc: "ru" | "lv") => withLocale(loc, async () => { await new Promise((r) => setTimeout(r, 5)); return t("common.common.dengi"); });
    expect(await Promise.all([run("lv"), run("ru"), run("lv")])).toEqual(["Nauda", "Деньги", "Nauda"]);
  });
  it("в lv ни одна строка не пустая и не показывает ключ: нет перевода — RU", () => {
    withLocale("lv", () => {
      const out = [verbsFor("post.publish", { instagram: true, slotLabel: "завтра 12:00", cancelUntil: "11:59" }), verbsFor("content.plan", { count: 3 }), verbsFor("campaign.send", { recipients: 5 }), verbsFor("unknown.kind"), burning({ overdueTasks: 3, stuckOrders: 1, lateReplies: 2 })];
      const texts = JSON.stringify(out);
      expect(texts).not.toMatch(/\b(decisions|today|common|nav|shell|autopilot)\.[a-zA-Z]+\.[a-zA-Z0-9]+/);
      for (const v of Object.values(out[0] as Record<string, unknown>)) if (typeof v === "string") expect(v.length).toBeGreaterThan(0);
    });
  });
});
