import { describe, expect, it } from "vitest";
import { digestKeyboard, rigaDay } from "@/lib/content/d/digest";

describe("content digest", () => {
  it("rigaDay: tomorrow in Riga time", () => {
    const d = rigaDay(new Date("2026-12-01T17:00:00Z"), 1);
    expect(d.ymd).toBe("2026-12-02");
    expect(d.start.toISOString()).toBe("2026-12-01T22:00:00.000Z");
    expect(d.end.toISOString()).toBe("2026-12-02T22:00:00.000Z");
  });
  it("keyboard approves at the planned time, never «now»", () => {
    const kb = digestKeyboard("p1", new Date("2026-12-02T16:00:00Z"));
    const data = kb.flat().map((b) => ("callback_data" in b ? b.callback_data : ""));
    expect(data).toContain("slot:p1");
    expect(data).not.toContain("pub:p1");
    expect(kb[0][0].text).toContain("18:00");
  });
});
