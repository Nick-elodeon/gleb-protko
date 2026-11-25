import { describe, expect, it } from "vitest";
import { shortMoney } from "@/components/ui";
import { fmtMoney } from "@/lib/money";
import { tr } from "@/i18n";

describe("короткие суммы в шапках (1 247 сделок и 1 571 752,76 € не сливаются в одно число)", () => {
  it("миллионы, тысячи и мелкие суммы", () => {
    expect(shortMoney(1_571_752.76)).toBe("1,57 млн €");
    expect(shortMoney(2_000_000)).toBe("2 млн €");
    expect(shortMoney(173_419.76)).toBe("173 тыс. €");
    expect(shortMoney(12_380)).toBe("12,4 тыс. €");
    expect(shortMoney(4_303)).toBe(fmtMoney(430_300));
    // целые с нулями на конце не теряют разряд (было «12 тыс. €» вместо «120 тыс. €»)
    expect(shortMoney(120_000)).toBe("120 тыс. €");
    expect(shortMoney(100_000)).toBe("100 тыс. €");
    expect(shortMoney(1_200_000)).toBe("1,2 млн €");
    expect(shortMoney(10_000_000)).toBe("10 млн €");
    expect(shortMoney(20_000)).toBe("20 тыс. €");
  });
  it("число сделок в подсказке колонки — с числом, а не «#»", () => {
    expect(tr("ru", "clients.board.sdelok", { count: 1 })).toBe("1 сделка");
    expect(tr("ru", "clients.board.sdelok", { count: 3 })).toBe("3 сделки");
    expect(tr("ru", "clients.board.sdelok", { count: 1289 })).toBe("1289 сделок");
    expect(tr("lv", "clients.board.sdelok", { count: 5 })).not.toContain("#");
  });
});
