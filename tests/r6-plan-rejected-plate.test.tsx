/**
 * Round 6 (14.12): the rejected plan's plate — «Прежний план на {даты} отклонён · Вернуть план» only on its own week, a light plate of
 * its own (not inside the collapsed «Убранные идеи»); with a newer plan of that week: «На эту неделю уже есть новый план», no restore.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanRejectedBanner, rejectedOnWeek, nbsp } from "@/app/(app)/content/plan/plan-waiting";

const R = { from: "2026-12-14", to: "2026-12-20" };

describe("rejected plan plate", () => {
  it("only on its own week", () => {
    expect(rejectedOnWeek(R, "2026-12-14", "2026-12-20")).toBe(true);
    expect(rejectedOnWeek(R, "2026-12-21", "2026-12-27")).toBe(false);
    expect(rejectedOnWeek(R, "2026-12-07", "2026-12-13")).toBe(false);
    expect(rejectedOnWeek(null, "2026-12-14", "2026-12-20")).toBe(false);
  });
  it("says «Прежний план … отклонён» and offers «Вернуть план»; dates never break", () => {
    const h = renderToStaticMarkup(<PlanRejectedBanner from="пн 14 дек" to="вс 20 дек" n={13} canRestore busy={false} onRestore={() => {}} />);
    expect(h).toContain(`Прежний план на ${nbsp("пн 14 дек")} — ${nbsp("вс 20 дек")} отклонён`);
    expect(h).toContain("Вернуть план");
    expect(h).not.toMatch(/class="card /);
  });
  it("a newer plan of that week: no restore, says why", () => {
    const h = renderToStaticMarkup(<PlanRejectedBanner from="a" to="b" n={13} canRestore busy={false} onRestore={() => {}} newer />);
    expect(h).toContain("На эту неделю уже есть новый план.");
    expect(h).not.toContain("plan-restore");
  });
  it("the proposals block (round 8): the plate is gated by its week and is not inside «Убранные идеи»", () => {
    const src = readFileSync("src/app/(app)/content/plan/proposals-block.tsx", "utf8");
    expect(src).toMatch(/rejectedOnWeek\(data\.rejected, period\.from, period\.to\)/);
    expect(src).not.toContain("plan-dropped-rejected");
    expect(src).toMatch(/newer=\{!!rejected\.newer\}/);
  });
});
