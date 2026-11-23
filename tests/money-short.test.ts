import { describe, expect, it } from "vitest";
import { shortMoney } from "@/components/ui";
import { fmtMoney } from "@/lib/money";

describe("короткие суммы в шапках (1 247 сделок и 1 571 752,76 € не сливаются в одно число)", () => {
  it("миллионы, тысячи и мелкие суммы", () => {
    expect(shortMoney(1_571_752.76)).toBe("1,57 млн €");
    expect(shortMoney(2_000_000)).toBe("2 млн €");
    expect(shortMoney(173_419.76)).toBe("173 тыс. €");
    expect(shortMoney(12_380)).toBe("12,4 тыс. €");
    expect(shortMoney(4_303)).toBe(fmtMoney(430_300));
  });
});
