import { describe, it, expect } from "vitest";
import { EstimateParseOutput } from "@/lib/estimates/parse";

/** 22.12: №444 — the model wrote a long «проверить» note and the whole answer was thrown away (a pointless length cap). */
describe("estimate parser output is not rejected for long texts", () => {
  const long = "Не понятно к какому окну относится эта строка и какая именно ткань имелась в виду в описании".repeat(3);
  it("long toCheck / unread / note strings and many items pass", () => {
    const r = EstimateParseOutput.safeParse({
      positions: [{ room: "Guļamistaba", windows: 2, toCheck: Array.from({ length: 12 }, () => long), unread: Array.from({ length: 12 }, () => long), note: long.repeat(3), blocks: [], extras: [] }],
      notes: long.repeat(20),
    });
    expect(r.success).toBe(true);
  });
  it("more than 30 positions pass", () => {
    const r = EstimateParseOutput.safeParse({ positions: Array.from({ length: 45 }, (_, i) => ({ room: `R${i}`, windows: 1, blocks: [], extras: [] })) });
    expect(r.success).toBe(true);
  });
});
