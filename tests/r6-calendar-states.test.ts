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
  it("round 9: the period's counts are the legend only — the summary's own counters («Запланировано · Вышло · Ошибка») are gone", () => {
    for (const lang of ["ru", "lv"]) {
      const m = JSON.parse(readFileSync(`src/messages/${lang}/series.json`, "utf8")) as Record<string, string>;
      for (const k of ["series.count.failed", "series.count.published", "series.count.scheduled", "series.count.ideas"]) expect(m[k]).toBeUndefined();
    }
    expect(withLocale("lv", () => t("content.cal.state.failed"))).toBeTruthy();
  });
  it("no feminine status word is left in the calendar texts", () => {
    const ru = JSON.parse(readFileSync("src/messages/ru/content.json", "utf8")) as Record<string, string>;
    const cal = Object.entries(ru).filter(([k]) => k.startsWith("content.cal."));
    expect(cal.filter(([, v]) => /Запланирована|Опубликована|Не опубликована|Не подтверждена/.test(v))).toEqual([]);
  });
});
