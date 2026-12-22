import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Owner: the bottom bar of an estimate must stay in one row on desktop and not jump when a label gets longer.
describe("estimate bottom bar layout", () => {
  const src = readFileSync("src/components/estimates/bar.tsx", "utf8");
  it("does not wrap on md and wider", () => { expect(src).toMatch(/flex-wrap[^"]*md:flex-nowrap/); });
  it("long values are truncated, not wrapped", () => { expect(src).toMatch(/max-w-\[11rem\] truncate/); });
  it("share is an icon below 2xl, the right-hand groups do not shrink", () => {
    expect(src).toContain("max-2xl:sr-only");
    expect(src).toMatch(/flex shrink-0 items-center gap-2/);
  });
});
