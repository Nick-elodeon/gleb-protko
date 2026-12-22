import { describe, it, expect } from "vitest";
import { z } from "zod";
import { parseClamped } from "@/lib/ai/clamp";

const S = z.object({ title: z.string().max(10), items: z.array(z.object({ note: z.string().max(5) })).max(2), n: z.number().max(3) });
describe("a model answer too long is cut, not rejected", () => {
  it("cuts long text and long lists", () => {
    const { res } = parseClamped(S, { title: "x".repeat(50), items: [{ note: "abcdefgh" }, { note: "q" }, { note: "z" }], n: 1 });
    expect(res.success).toBe(true);
    if (res.success) { expect(res.data.title).toHaveLength(10); expect(res.data.items).toHaveLength(2); expect(res.data.items[0].note).toBe("abcde"); }
  });
  it("still rejects a real error (a number out of range)", () => {
    const { res } = parseClamped(S, { title: "a", items: [], n: 99 });
    expect(res.success).toBe(false);
  });
});
