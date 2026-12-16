import { describe, it, expect } from "vitest";
import { titleWithCount } from "@/components/shell/sound-pref";

describe("tab title counter", () => {
  it("(12) Входящие · Gleb Protko on the inbox, the counter is replaced not stacked, 0 removes it", () => {
    expect(titleWithCount("Gleb Protko", 12, true)).toBe("(12) Входящие · Gleb Protko");
    expect(titleWithCount("(12) Входящие · Gleb Protko", 13, true)).toBe("(13) Входящие · Gleb Protko");
    expect(titleWithCount("(13) Входящие · Gleb Protko", 0, true)).toBe("Входящие · Gleb Protko");
    expect(titleWithCount("Задачи · Gleb Protko", 3, false)).toBe("(3) Задачи · Gleb Protko");
    expect(titleWithCount("Gleb Protko", 150, false)).toBe("(99+) Gleb Protko");
  });
});
