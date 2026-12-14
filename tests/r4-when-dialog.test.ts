/**
 * Round 4 (14.12): «Когда выпустить?» — the sticker box starts OFF, a weekday never resets «До», the button says «постов», the date and time
 * fields overwrite under the caret (no select-all), the window keeps its height when «Пост в ленте ↔ Сторис» switches. Pure parts + source.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { initialPlan, withRule, confirmLabel, UNTIL_DEFAULT_DAYS } from "@/components/content/series/when-picker";
import { maskedEdit, maskDateText, maskTimeText } from "@/components/ui/date-time-field";
import { addDaysYmd, wallToInstant } from "@/lib/content/series/rule";

const NOW = wallToInstant("2026-12-16", "10:00").getTime();

describe("«Когда выпустить?» defaults", () => {
  it("the sticker box is OFF by default, also for a story whose stored sticker is empty", () => {
    expect(initialPlan(null, null, null, NOW).sticker.on).toBe(false);
    expect(initialPlan(null, {}, null, NOW).sticker.on).toBe(false);
    expect(initialPlan(null, { link: "", note: " " }, null, NOW).sticker.on).toBe(false);
    expect(initialPlan(null, { link: "https://polar.lv" }, null, NOW).sticker.on).toBe(true);
  });
  it("choosing weekdays keeps «До»", () => {
    const p0 = { ...initialPlan(wallToInstant("2026-12-18", "18:00").toISOString(), null, null, NOW), mode: "repeat" as const, until: "2027-02-10" };
    expect(withRule(p0, { byWeekday: [1] }, NOW).until).toBe("2027-02-10");
    expect(withRule(withRule(p0, { byWeekday: [1] }, NOW), { byWeekday: [1, 4] }, NOW).until).toBe("2027-02-10");
    const p1 = { ...initialPlan(wallToInstant("2026-12-18", "18:00").toISOString(), null, null, NOW), mode: "repeat" as const };
    expect(withRule(p1, { byWeekday: [2] }, NOW).until).toBe(addDaysYmd("2026-12-18", UNTIL_DEFAULT_DAYS));
  });
  it("the button counts posts with the right plural", () => {
    const at = wallToInstant("2026-12-18", "18:00");
    expect(confirmLabel(7, at)).toMatch(/^Одобрить и запланировать 7 постов с /u);
    expect(confirmLabel(2, at)).toMatch(/^Одобрить и запланировать 2 поста с /u);
    expect(confirmLabel(21, at)).toMatch(/^Одобрить и запланировать 21 пост с /u);
  });
});

describe("date and time fields: a real input mask", () => {
  it("typing into a full date overwrites the digit after the caret and keeps the caret there", () => {
    // «14.12.2026», caret after «1», the person types «5»: the browser holds «154.12.2026», caret 2
    expect(maskedEdit("154.12.2026", 2, 8, maskDateText, true)).toEqual({ value: "15.12.2026", caret: 3 });
    // caret before the month, types «0»: «14.012.2026» → «14.02.2026»
    expect(maskedEdit("14.012.2026", 4, 8, maskDateText, true)).toEqual({ value: "14.02.2026", caret: 4 });
    // the year: caret after «20», types «7» → 2076? no: «14.12.207|26» → «14.12.2076»
    expect(maskedEdit("14.12.20726", 9, 8, maskDateText, true).value).toBe("14.12.2076");
    // an empty field still fills from the left
    expect(maskedEdit("1", 1, 8, maskDateText, true)).toEqual({ value: "1", caret: 1 });
    expect(maskedEdit("141", 3, 8, maskDateText, true)).toEqual({ value: "14.1", caret: 4 });
  });
  it("time overwrites too; deleting does not jump", () => {
    expect(maskedEdit("198:00", 2, 4, maskTimeText, true)).toEqual({ value: "19:00", caret: 3 });
    expect(maskedEdit("18:0", 4, 4, maskTimeText, false)).toEqual({ value: "18:0", caret: 4 });
  });
  it("the fields allow one transient character (no select-all needed)", () => {
    const src = readFileSync("src/components/ui/date-time-field.tsx", "utf8");
    expect(src).not.toMatch(/maxLength=\{10\}/);
    expect(src).not.toMatch(/maxLength=\{5\}/);
  });
});

describe("the window does not jump", () => {
  it("the slot hint keeps its line; round 6: the sticker block is not reserved for a feed post (the footer is fixed instead)", () => {
    const picker = readFileSync("src/components/content/series/when-picker.tsx", "utf8");
    expect(picker).toMatch(/stickerBlockShown\(story, reserveSticker\)/);
    expect(picker).toMatch(/min-h-\[1\.25rem\][^\n]*when-slot-hint|when-slot-hint[^\n]*min-h-\[1\.25rem\]/);
    const panel = readFileSync("src/app/(app)/content/posts/[id]/carousel-panel.tsx", "utf8");
    expect(panel).not.toMatch(/reserveSticker=/);
  });
});
