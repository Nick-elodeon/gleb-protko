/** Рабочие часы и время первого ответа (16.12): считается только рабочее время, ночь и выходной — таймер стоит. */
import { describe, it, expect } from "vitest";
import { addWorkingMinutes, closedPeriodKey, isOpenAt, nextOpening, workingMinutesBetween } from "@/lib/crm/working-hours";
import { DEFAULT_HOURS } from "@/lib/crm/routing";
import { ruleSuggest } from "@/lib/crm/leads";

const HS = DEFAULT_HOURS.homestory, POLAR = DEFAULT_HOURS.polar;
// декабрь: Рига = UTC+2. 2026-12-18 — пятница, 19 — суббота, 20 — воскресенье, 21 — понедельник.
const riga = (s: string) => new Date(`${s}+02:00`);

describe("рабочие часы", () => {
  it("открыт / закрыт", () => {
    expect(isOpenAt(riga("2026-12-16T12:00:00"), HS)).toBe(true);
    expect(isOpenAt(riga("2026-12-16T18:00:00"), HS)).toBe(false);
    expect(isOpenAt(riga("2026-12-19T13:59:00"), HS)).toBe(true);
    expect(isOpenAt(riga("2026-12-20T12:00:00"), HS)).toBe(false); // воскресенье — выходной
    expect(isOpenAt(riga("2026-12-20T12:00:00"), POLAR)).toBe(true);
  });

  it("ночь: пятница 21:00 + 15 мин → суббота 10:15", () => {
    expect(addWorkingMinutes(riga("2026-12-18T21:00:00"), 15, HS).toISOString()).toBe(riga("2026-12-19T10:15:00").toISOString());
  });

  it("выходной: суббота 13:50 + 15 мин → понедельник 09:05 (10 мин в субботу, 5 в понедельник)", () => {
    expect(addWorkingMinutes(riga("2026-12-19T13:50:00"), 15, HS).toISOString()).toBe(riga("2026-12-21T09:05:00").toISOString());
  });

  it("Polar каждый день 8–22: 21:55 + 15 → 08:10 следующего дня; днём — просто +15", () => {
    expect(addWorkingMinutes(riga("2026-12-16T21:55:00"), 15, POLAR).toISOString()).toBe(riga("2026-12-17T08:10:00").toISOString());
    expect(addWorkingMinutes(riga("2026-12-16T12:00:00"), 15, POLAR).toISOString()).toBe(riga("2026-12-16T12:15:00").toISOString());
  });

  it("рабочие минуты между: пятница 17:00 → понедельник 10:00 = 60 + 240 + 60", () => {
    expect(workingMinutesBetween(riga("2026-12-18T17:00:00"), riga("2026-12-21T10:00:00"), HS)).toBe(360);
    expect(workingMinutesBetween(riga("2026-12-18T20:00:00"), riga("2026-12-18T23:00:00"), HS)).toBe(0);
  });

  it("закрытый период: 23:00 и 03:00 одной ночи — один ключ; суббота после 14:00 — до понедельника; днём — null", () => {
    const a = closedPeriodKey(riga("2026-12-18T23:00:00"), HS), b = closedPeriodKey(riga("2026-12-19T03:00:00"), HS);
    expect(a).toBe(b);
    expect(a).toBe(riga("2026-12-19T10:00:00").toISOString());
    expect(closedPeriodKey(riga("2026-12-19T15:00:00"), HS)).toBe(riga("2026-12-21T09:00:00").toISOString());
    expect(closedPeriodKey(riga("2026-12-16T12:00:00"), HS)).toBeNull();
    expect(nextOpening(riga("2026-12-16T12:00:00"), HS).toISOString()).toBe(riga("2026-12-16T12:00:00").toISOString());
  });

  it("без часов — таймер как раньше (просто минуты)", () => {
    const t = riga("2026-12-20T03:00:00");
    expect(addWorkingMinutes(t, 15, {}).getTime() - t.getTime()).toBe(15 * 60_000);
  });
});

describe("предложение правилами (без ИИ)", () => {
  it("HomeStory: изделия по словам; химчистка — отдельная услуга; поставщик — «не заявка?»", () => {
    expect(ruleSuggest("homestory", "Римские в спальню и тюль в гостиную, карниз тоже ваш")).toMatchObject({ serviceKey: "order", productKinds: expect.arrayContaining(["roman", "curtains", "cornices"]), notLeadReason: null });
    expect(ruleSuggest("homestory", "Химчистка штор, 3 пары — когда заберёте?")).toMatchObject({ serviceKey: "cleaning", productKinds: [] });
    expect(ruleSuggest("homestory", "Прайс на блэкаут-ткани 2027, просим подтвердить").notLeadReason).toBeTruthy();
  });
  it("Polar: запись, абонемент, аренда купели", () => {
    expect(ruleSuggest("polar", "Можно на субботу на 18:00 двоих? Сауна + купель").serviceKey).toBe("booking");
    expect(ruleSuggest("polar", "Сколько стоит аренда купели на выходные в Юрмалу?").serviceKey).toBe("tub_rent");
    expect(ruleSuggest("polar", "Абонемент ещё действует?").serviceKey).toBe("pass");
  });
});
