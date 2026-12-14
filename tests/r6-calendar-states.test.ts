/** Round 6 (14.12): the calendar's status filters said «Запланирована / Опубликована / Не опубликована» while its summary says «Запланировано · Вышло · Ошибка». Glossary: «Запланирован / Вышел / Ошибка». */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { t } from "@/i18n";
import { withLocale } from "@/i18n/server";

describe("calendar states in the glossary words", () => {
  it("filters, day groups and tips", () => {
    expect(t("content.cal.state.scheduled")).toBe("Запланирован");
    expect(t("content.cal.state.published")).toBe("Вышел");
    expect(t("content.cal.state.failed")).toBe("Ошибка");
    expect(t("content.cal.day.group.scheduled")).toBe("Запланирован");
    expect(t("content.cal.day.group.published")).toBe("Вышел");
    expect(t("content.cal.day.group.failed")).toBe("Ошибка");
    expect(t("content.cal.tip.publishedAt", { time: "12:00" })).toBe("Вышел в 12:00");
  });
  it("the same stems as the period summary («Запланировано · Вышло · Ошибка»)", () => {
    expect(t("series.count.failed")).toBe(t("content.cal.state.failed"));
    expect(t("series.count.published").slice(0, 3)).toBe(t("content.cal.state.published").slice(0, 3));
    expect(t("series.count.scheduled").slice(0, 11)).toBe(t("content.cal.state.scheduled").slice(0, 11));
    expect(withLocale("lv", () => t("content.cal.state.failed"))).toBe(withLocale("lv", () => t("series.count.failed")));
  });
  it("no feminine status word is left in the calendar texts", () => {
    const ru = JSON.parse(readFileSync("src/messages/ru/content.json", "utf8")) as Record<string, string>;
    const cal = Object.entries(ru).filter(([k]) => k.startsWith("content.cal."));
    expect(cal.filter(([, v]) => /Запланирована|Опубликована|Не опубликована|Не подтверждена/.test(v))).toEqual([]);
  });
});
