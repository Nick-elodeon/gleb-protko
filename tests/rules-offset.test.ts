/** П9: срок автозадач словами: «15 минут», а не «0.25 часов». */
import { describe, it, expect } from "vitest";
import { splitOffset, joinOffset, durationWords, offsetWords, plural } from "@/lib/crm/rules-meta";

describe("срок автозадачи", () => {
  it("15 минут показываем как 15 минут, а не 0.25 часа", () => {
    expect(splitOffset(15)).toEqual({ n: 15, unit: "min" });
    expect(durationWords(15)).toBe("15 минут");
    expect(offsetWords(15)).toBe("через 15 минут");
    expect(durationWords(30)).toBe("30 минут");
    expect(durationWords(90)).toBe("90 минут");
  });
  it("круглые часы и дни — крупной единицей, с правильным склонением", () => {
    expect(durationWords(60)).toBe("1 час");
    expect(durationWords(120)).toBe("2 часа");
    expect(durationWords(300)).toBe("5 часов");
    expect(durationWords(1440)).toBe("1 день");
    expect(durationWords(2880)).toBe("2 дня");
    expect(durationWords(7200)).toBe("5 дней");
    expect(plural(11, "минута", "минуты", "минут")).toBe("минут");
    expect(plural(21, "минута", "минуты", "минут")).toBe("минута");
    expect(plural(22, "минута", "минуты", "минут")).toBe("минуты");
  });
  it("до события и сразу", () => {
    expect(offsetWords(-1440)).toBe("за 1 день до");
    expect(offsetWords(-180)).toBe("за 3 часа до");
    expect(offsetWords(0)).toBe("сразу");
  });
  it("обратно в минуты со знаком правила, без дробей и отрицательных чисел", () => {
    expect(joinOffset(15, "min", "after")).toBe(15);
    expect(joinOffset(2, "hour", "before")).toBe(-120);
    expect(joinOffset(3, "day", "after")).toBe(4320);
    expect(joinOffset(-5, "hour", "after")).toBe(0);
    expect(joinOffset(Number.NaN, "min", "after")).toBe(0);
  });
  it("в тексте формы нет дробных часов и «0.25»", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/settings/rules-form.tsx", "utf8");
    expect(src).not.toMatch(/step=\{0\.25\}/);
    expect(src).not.toMatch(/часов\b.*0\.25/);
  });
});
